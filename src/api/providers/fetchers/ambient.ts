// kilocode_change - new file
import { z } from "zod"

import { AMBIENT_DEFAULT_BASE_URL } from "@roo-code/types"

import { parseApiPrice } from "../../../shared/cost"
import type { ModelRecord } from "../../../shared/api"

import { DEFAULT_HEADERS } from "../constants"

const ambientPricingSchema = z.object({
	prompt: z.string().optional().nullish(),
	completion: z.string().optional().nullish(),
	input_cache_read: z.string().optional().nullish(),
	input_cache_write: z.string().optional().nullish(),
})

const ambientModelSchema = z.object({
	id: z.string(),
	name: z.string().optional().nullish(),
	description: z.string().optional().nullish(),
	context_length: z.number().optional().nullish(),
	max_output_length: z.number().optional().nullish(),
	input_modalities: z.array(z.string()).optional().nullish(),
	supported_features: z.array(z.string()).optional().nullish(),
	pricing: ambientPricingSchema.optional().nullish(),
})

const ambientModelsResponseSchema = z.object({
	data: z.array(ambientModelSchema),
})

const AMBIENT_MODELS_TIMEOUT_MS = 15_000
const MAX_ERROR_DETAIL_LENGTH = 500

function getRequestSignal(timeoutMs: number): {
	signal: AbortSignal
	cleanup: () => void
} {
	if (typeof AbortSignal.timeout === "function") {
		return {
			signal: AbortSignal.timeout(timeoutMs),
			cleanup: () => {},
		}
	}

	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), timeoutMs)

	return {
		signal: controller.signal,
		cleanup: () => clearTimeout(timeout),
	}
}

function getErrorDetail(responseBody: string): string {
	const detail = responseBody.trim()
	if (!detail) {
		return ""
	}

	try {
		const parsed = JSON.parse(detail) as {
			error?: {
				message?: string
			}
			message?: string
			detail?: string
		}
		const parsedDetail = parsed.error?.message || parsed.message || parsed.detail
		if (typeof parsedDetail === "string" && parsedDetail.trim()) {
			return parsedDetail.trim()
		}
	} catch {
		// Keep plain-text response bodies as-is.
	}

	return detail
}

export function resolveAmbientBaseUrl(baseUrl?: string): string {
	const normalized = (baseUrl || AMBIENT_DEFAULT_BASE_URL).replace(/\/+$/, "")
	return normalized.endsWith("/v1") ? normalized : `${normalized}/v1`
}

export async function getAmbientModels(options?: {
	apiKey?: string
	baseUrl?: string
	timeoutMs?: number
}): Promise<ModelRecord> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		...DEFAULT_HEADERS,
	}

	if (options?.apiKey) {
		headers.Authorization = `Bearer ${options.apiKey}`
	}

	const modelsUrl = `${resolveAmbientBaseUrl(options?.baseUrl)}/models`
	const timeoutMs = options?.timeoutMs ?? AMBIENT_MODELS_TIMEOUT_MS
	const { signal, cleanup } = getRequestSignal(timeoutMs)
	let response: Response

	try {
		response = await fetch(modelsUrl, {
			headers,
			signal,
		})
	} catch (error) {
		if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
			throw new Error(`Failed to fetch Ambient models: Request timed out after ${timeoutMs}ms`)
		}
		throw error
	} finally {
		cleanup()
	}

	if (!response.ok) {
		const statusText = response.statusText ? ` ${response.statusText}` : ""
		let errorDetail = ""
		try {
			errorDetail = getErrorDetail(await response.text())
		} catch {
			// Ignore response-body parsing failures and keep base HTTP error.
		}
		const formattedErrorDetail = errorDetail ? ` - ${errorDetail.slice(0, MAX_ERROR_DETAIL_LENGTH)}` : ""
		throw new Error(`Failed to fetch Ambient models: HTTP ${response.status}${statusText}${formattedErrorDetail}`)
	}

	const json = await response.json()
	const parsed = ambientModelsResponseSchema.safeParse(json)

	if (!parsed.success) {
		console.error("Ambient models response is invalid", parsed.error.format())
	}

	const data = parsed.success ? parsed.data.data : (json as { data?: unknown[] })?.data

	if (!Array.isArray(data)) {
		throw new Error("Failed to fetch Ambient models: Unexpected response format")
	}

	const models: ModelRecord = {}

	for (const rawModel of data) {
		const result = ambientModelSchema.safeParse(rawModel)
		if (!result.success) {
			continue
		}

		const model = result.data
		const contextWindow = model.context_length ?? 128_000
		const maxTokens = model.max_output_length ?? Math.ceil(contextWindow * 0.2)
		const supportsNativeTools = model.supported_features?.includes("tools") ?? false
		const cacheWritesPrice = parseApiPrice(model.pricing?.input_cache_write)
		const cacheReadsPrice = parseApiPrice(model.pricing?.input_cache_read)

		models[model.id] = {
			maxTokens,
			contextWindow,
			supportsImages: model.input_modalities?.includes("image") ?? false,
			supportsPromptCache: typeof cacheWritesPrice !== "undefined" || typeof cacheReadsPrice !== "undefined",
			supportsReasoningEffort: model.supported_features?.includes("reasoning") ?? false,
			supportsNativeTools,
			defaultToolProtocol: supportsNativeTools ? "native" : undefined,
			inputPrice: parseApiPrice(model.pricing?.prompt),
			outputPrice: parseApiPrice(model.pricing?.completion),
			cacheWritesPrice,
			cacheReadsPrice,
			description: model.description || model.name || undefined,
		}
	}

	return models
}
