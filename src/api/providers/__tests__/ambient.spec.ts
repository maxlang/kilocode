// kilocode_change - new file
import { Anthropic } from "@anthropic-ai/sdk"

import { ambientDefaultModelInfo } from "@roo-code/types"

import { AmbientHandler } from "../ambient"

const { mockCreate, mockGetModels, mockGetModelsFromCache } = vi.hoisted(() => ({
	mockCreate: vi.fn(),
	mockGetModels: vi.fn(),
	mockGetModelsFromCache: vi.fn(),
}))

vi.mock("openai", () => ({
	default: vi.fn().mockImplementation(() => ({
		chat: {
			completions: {
				create: mockCreate,
			},
		},
	})),
}))

vi.mock("../fetchers/modelCache", () => ({
	getModels: mockGetModels,
	getModelsFromCache: mockGetModelsFromCache,
}))

describe("AmbientHandler", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mockGetModelsFromCache.mockReturnValue(undefined)
		mockGetModels.mockResolvedValue({
			"ambient/large": {
				maxTokens: 4096,
				contextWindow: 128000,
				supportsImages: false,
				supportsPromptCache: true,
			},
		})
	})

	it("handles streaming chunks that omit choices", async () => {
		mockCreate.mockResolvedValueOnce({
			[Symbol.asyncIterator]: async function* () {
				yield { id: "chunk-usage-only" }
				yield {
					choices: [
						{
							delta: { content: "ambient response" },
							finish_reason: null,
						},
					],
				}
				yield {
					usage: {
						prompt_tokens: 12,
						completion_tokens: 7,
						prompt_tokens_details: {
							cached_tokens: 3,
							cache_write_tokens: 2,
						},
					},
				}
			},
		})

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large",
		})

		const messages: Anthropic.Messages.MessageParam[] = [{ role: "user", content: "hello" }]
		const chunks = []

		for await (const chunk of handler.createMessage("system prompt", messages)) {
			chunks.push(chunk)
		}

		expect(chunks).toEqual([
			{ type: "text", text: "ambient response" },
			{
				type: "usage",
				inputTokens: 12,
				outputTokens: 7,
				cacheWriteTokens: 2,
				cacheReadTokens: 3,
			},
		])
	})

	it("returns empty string when completion response has no choices", async () => {
		mockCreate.mockResolvedValueOnce({ id: "completion-without-choices" })

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large",
		})

		await expect(handler.completePrompt("test prompt")).resolves.toBe("")
	})

	it("keeps explicit ambientModelId when missing from fetched models", async () => {
		mockGetModels.mockResolvedValueOnce({})

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large:beta",
		})

		const model = await handler.fetchModel()

		expect(model.id).toBe("ambient/large:beta")
		expect(model.info).toEqual(
			expect.objectContaining({
				maxTokens: ambientDefaultModelInfo.maxTokens,
				contextWindow: ambientDefaultModelInfo.contextWindow,
			}),
		)
	})

	it("keeps a stable tool call id for fragmented chunks without id", async () => {
		mockCreate.mockResolvedValueOnce({
			[Symbol.asyncIterator]: async function* () {
				yield {
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: "call_1",
										function: { name: "search_files", arguments: '{"path":"src"' },
									},
								],
							},
							finish_reason: null,
						},
					],
				}
				yield {
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										function: { arguments: "}" },
									},
								],
							},
							finish_reason: null,
						},
					],
				}
				yield {
					choices: [
						{
							delta: {},
							finish_reason: "tool_calls",
						},
					],
				}
			},
		})

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large",
		})

		const chunks = []
		for await (const chunk of handler.createMessage("system prompt", [])) {
			chunks.push(chunk)
		}

		const partialChunks = chunks.filter((chunk) => chunk.type === "tool_call_partial")
		const endChunks = chunks.filter((chunk) => chunk.type === "tool_call_end")

		expect(partialChunks).toEqual([
			{
				type: "tool_call_partial",
				index: 0,
				id: "call_1",
				name: "search_files",
				arguments: '{"path":"src"',
			},
			{
				type: "tool_call_partial",
				index: 0,
				id: "call_1",
				name: undefined,
				arguments: "}",
			},
		])
		expect(endChunks).toEqual([{ type: "tool_call_end", id: "call_1" }])
	})

	it("uses the provider id when it arrives after initial chunks without id", async () => {
		mockCreate.mockResolvedValueOnce({
			[Symbol.asyncIterator]: async function* () {
				yield {
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										function: { name: "search_files", arguments: '{"path":"src"' },
									},
								],
							},
							finish_reason: null,
						},
					],
				}
				yield {
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: "call_real",
										function: { arguments: "}" },
									},
								],
							},
							finish_reason: null,
						},
					],
				}
				yield {
					choices: [
						{
							delta: {},
							finish_reason: "tool_calls",
						},
					],
				}
			},
		})

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large",
		})

		const chunks = []
		for await (const chunk of handler.createMessage("system prompt", [])) {
			chunks.push(chunk)
		}

		const partialChunks = chunks.filter((chunk) => chunk.type === "tool_call_partial")
		const endChunks = chunks.filter((chunk) => chunk.type === "tool_call_end")

		expect(partialChunks).toEqual([
			{
				type: "tool_call_partial",
				index: 0,
				id: "call_real",
				name: "search_files",
				arguments: '{"path":"src"',
			},
			{
				type: "tool_call_partial",
				index: 0,
				id: "call_real",
				name: undefined,
				arguments: "}",
			},
		])
		expect(endChunks).toEqual([{ type: "tool_call_end", id: "call_real" }])
	})

	it("generates a synthetic tool call id when no id is ever provided", async () => {
		mockCreate.mockResolvedValueOnce({
			[Symbol.asyncIterator]: async function* () {
				yield {
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										function: { name: "search_files", arguments: '{"path":"src"}' },
									},
								],
							},
							finish_reason: null,
						},
					],
				}
				yield {
					choices: [
						{
							delta: {},
							finish_reason: "tool_calls",
						},
					],
				}
			},
		})

		const handler = new AmbientHandler({
			ambientApiKey: "test-key",
			ambientModelId: "ambient/large",
		})

		const chunks = []
		for await (const chunk of handler.createMessage("system prompt", [])) {
			chunks.push(chunk)
		}

		const partialChunks = chunks.filter((chunk) => chunk.type === "tool_call_partial")
		const endChunks = chunks.filter((chunk) => chunk.type === "tool_call_end")

		expect(partialChunks).toEqual([
			{
				type: "tool_call_partial",
				index: 0,
				id: "ambient_tool_call_0",
				name: "search_files",
				arguments: '{"path":"src"}',
			},
		])
		expect(endChunks).toEqual([{ type: "tool_call_end", id: "ambient_tool_call_0" }])
	})
})
