// kilocode_change - new file
import { Anthropic } from "@anthropic-ai/sdk"
import OpenAI from "openai"

import { ambientDefaultModelId, ambientDefaultModelInfo } from "@roo-code/types"

import type { ApiHandlerOptions, ModelRecord } from "../../shared/api"

import { ApiStream } from "../transform/stream"
import { convertToOpenAiMessages } from "../transform/openai-format"
import { getModelParams } from "../transform/model-params"
import type { ApiHandlerCreateMessageMetadata, SingleCompletionHandler } from "../index"

import { getModels } from "./fetchers/modelCache"
import { resolveAmbientBaseUrl } from "./fetchers/ambient"
import { RouterProvider } from "./router-provider"
import { handleOpenAIError } from "./utils/openai-error-handler"

export class AmbientHandler extends RouterProvider implements SingleCompletionHandler {
	protected override models: ModelRecord = {}

	constructor(options: ApiHandlerOptions) {
		super({
			options,
			name: "ambient",
			baseURL: resolveAmbientBaseUrl(options.ambientBaseUrl),
			apiKey: options.ambientApiKey,
			modelId: options.ambientModelId,
			defaultModelId: ambientDefaultModelId,
			defaultModelInfo: ambientDefaultModelInfo,
		})
	}

	public override async fetchModel() {
		this.models = await getModels({
			provider: "ambient",
			apiKey: this.options.ambientApiKey,
			baseUrl: this.options.ambientBaseUrl,
		})

		return this.getModel()
	}

	override getModel() {
		const model = super.getModel()
		const configuredModelId = this.options.ambientModelId
		// kilocode_change start
		// Keep explicit Ambient model IDs instead of silently switching to the provider default.
		// This prevents hidden model substitution when model lists are stale/unavailable.
		const shouldPreserveExplicitModelId =
			!!configuredModelId &&
			configuredModelId !== this.defaultModelId &&
			model.id === this.defaultModelId &&
			!this.models[configuredModelId]

		const effectiveModelId = shouldPreserveExplicitModelId ? configuredModelId : model.id
		const info = shouldPreserveExplicitModelId ? this.defaultModelInfo : model.info
		// kilocode_change end

		const params = getModelParams({
			format: "openai",
			modelId: effectiveModelId,
			model: info,
			settings: this.options,
		})

		return { id: effectiveModelId, info, ...params }
	}

	// kilocode_change start
	private getToolCallId(
		toolCall: {
			id?: string
			index?: number
		},
		toolCallIdsByIndex: Map<number, string>,
		options?: {
			allowSyntheticFallback?: boolean
		},
	): string | undefined {
		const toolCallIndex = toolCall.index ?? 0
		const existingId = toolCallIdsByIndex.get(toolCallIndex)
		if (existingId) {
			return existingId
		}

		if (toolCall.id) {
			toolCallIdsByIndex.set(toolCallIndex, toolCall.id)
			return toolCall.id
		}

		if (!options?.allowSyntheticFallback) {
			return undefined
		}

		const syntheticId = `ambient_tool_call_${toolCallIndex}`
		toolCallIdsByIndex.set(toolCallIndex, syntheticId)
		return syntheticId
	}
	// kilocode_change end

	override async *createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		const { id: model, maxTokens: max_tokens, temperature } = await this.fetchModel()

		const openAiMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
			{ role: "system", content: systemPrompt },
			...convertToOpenAiMessages(messages),
		]

		const completionParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
			model,
			max_tokens,
			messages: openAiMessages,
			stream: true,
			stream_options: { include_usage: true },
			...(metadata?.tools && { tools: this.convertToolsForOpenAI(metadata.tools) }),
			...(metadata?.tool_choice && { tool_choice: metadata.tool_choice }),
			...(metadata?.toolProtocol === "native" && {
				parallel_tool_calls: metadata.parallelToolCalls ?? false,
			}),
		}

		if (this.supportsTemperature(model)) {
			completionParams.temperature = temperature
		}

		let stream
		try {
			stream = await this.client.chat.completions.create(completionParams)
		} catch (error) {
			throw handleOpenAIError(error, "Ambient")
		}

		let lastUsage: OpenAI.CompletionUsage | undefined
		const activeToolCallIds = new Set<string>()
		const toolCallIdsByIndex = new Map<number, string>()
		const pendingToolCallsByIndex = new Map<number, Array<{ name?: string; arguments?: string }>>()

		for await (const chunk of stream) {
			const choice = chunk.choices?.[0]
			const delta = choice?.delta
			const finishReason = choice?.finish_reason

			if (delta?.content) {
				yield { type: "text", text: delta.content }
			}

			if (delta) {
				for (const key of ["reasoning_content", "reasoning"] as const) {
					if (key in delta) {
						const reasoningContent = ((delta as any)[key] as string | undefined) || ""
						if (reasoningContent.trim()) {
							yield { type: "reasoning", text: reasoningContent }
						}
						break
					}
				}
			}

			if (delta?.tool_calls) {
				for (const toolCall of delta.tool_calls) {
					const toolCallIndex = toolCall.index ?? 0
					const toolCallId = this.getToolCallId(toolCall, toolCallIdsByIndex)
					if (!toolCallId) {
						const pendingToolCalls = pendingToolCallsByIndex.get(toolCallIndex) ?? []
						pendingToolCalls.push({
							name: toolCall.function?.name,
							arguments: toolCall.function?.arguments,
						})
						pendingToolCallsByIndex.set(toolCallIndex, pendingToolCalls)
						continue
					}

					const pendingToolCalls = pendingToolCallsByIndex.get(toolCallIndex)
					if (pendingToolCalls?.length) {
						for (const pendingToolCall of pendingToolCalls) {
							yield {
								type: "tool_call_partial",
								index: toolCallIndex,
								id: toolCallId,
								name: pendingToolCall.name,
								arguments: pendingToolCall.arguments,
							}
						}
						pendingToolCallsByIndex.delete(toolCallIndex)
					}

					activeToolCallIds.add(toolCallId)

					yield {
						type: "tool_call_partial",
						index: toolCallIndex,
						id: toolCallId,
						name: toolCall.function?.name,
						arguments: toolCall.function?.arguments,
					}
				}
			}

			if (finishReason === "tool_calls") {
				for (const [toolCallIndex, pendingToolCalls] of pendingToolCallsByIndex.entries()) {
					const fallbackToolCallId = this.getToolCallId({ index: toolCallIndex }, toolCallIdsByIndex, {
						allowSyntheticFallback: true,
					})
					if (!fallbackToolCallId) {
						continue
					}

					activeToolCallIds.add(fallbackToolCallId)
					for (const pendingToolCall of pendingToolCalls) {
						yield {
							type: "tool_call_partial",
							index: toolCallIndex,
							id: fallbackToolCallId,
							name: pendingToolCall.name,
							arguments: pendingToolCall.arguments,
						}
					}
				}
				pendingToolCallsByIndex.clear()

				if (activeToolCallIds.size > 0) {
					for (const id of activeToolCallIds) {
						yield { type: "tool_call_end", id }
					}
					activeToolCallIds.clear()
				}
			}

			if (chunk.usage) {
				lastUsage = chunk.usage
			}
		}

		for (const [toolCallIndex, pendingToolCalls] of pendingToolCallsByIndex.entries()) {
			const fallbackToolCallId = this.getToolCallId({ index: toolCallIndex }, toolCallIdsByIndex, {
				allowSyntheticFallback: true,
			})
			if (!fallbackToolCallId) {
				continue
			}

			activeToolCallIds.add(fallbackToolCallId)
			for (const pendingToolCall of pendingToolCalls) {
				yield {
					type: "tool_call_partial",
					index: toolCallIndex,
					id: fallbackToolCallId,
					name: pendingToolCall.name,
					arguments: pendingToolCall.arguments,
				}
			}
		}
		pendingToolCallsByIndex.clear()

		if (activeToolCallIds.size > 0) {
			for (const id of activeToolCallIds) {
				yield { type: "tool_call_end", id }
			}
			activeToolCallIds.clear()
		}

		if (lastUsage) {
			const promptTokensDetails = (
				lastUsage as OpenAI.CompletionUsage & {
					prompt_tokens_details?: {
						cache_write_tokens?: number
						caching_tokens?: number
						cached_tokens?: number
					}
				}
			).prompt_tokens_details

			yield {
				type: "usage",
				inputTokens: lastUsage.prompt_tokens || 0,
				outputTokens: lastUsage.completion_tokens || 0,
				cacheWriteTokens: promptTokensDetails?.cache_write_tokens ?? promptTokensDetails?.caching_tokens,
				cacheReadTokens: promptTokensDetails?.cached_tokens,
			}
		}
	}

	async completePrompt(prompt: string): Promise<string> {
		const { id: model, maxTokens: max_tokens, temperature } = await this.fetchModel()

		const completionParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
			model,
			max_tokens,
			messages: [{ role: "user", content: prompt }],
		}

		if (this.supportsTemperature(model)) {
			completionParams.temperature = temperature
		}

		try {
			const response = await this.client.chat.completions.create(completionParams)
			const content = response.choices?.[0]?.message?.content
			return typeof content === "string" ? content : ""
		} catch (error) {
			throw handleOpenAIError(error, "Ambient")
		}
	}
}
