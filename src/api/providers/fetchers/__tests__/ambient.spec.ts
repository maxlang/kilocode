// kilocode_change - new file
import { describe, it, expect, vi, beforeEach } from "vitest"

import { getAmbientModels, resolveAmbientBaseUrl } from "../ambient"

const mockFetch = vi.fn()
global.fetch = mockFetch as any

describe("ambient fetcher", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("normalizes base URLs to /v1", () => {
		expect(resolveAmbientBaseUrl()).toBe("https://api.ambient.xyz/v1")
		expect(resolveAmbientBaseUrl("https://api.ambient.xyz")).toBe("https://api.ambient.xyz/v1")
		expect(resolveAmbientBaseUrl("https://api.ambient.xyz/v1/")).toBe("https://api.ambient.xyz/v1")
	})

	it("fetches and parses models", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: true,
			json: async () => ({
				data: [
					{
						id: "ambient/large",
						name: "GLM 4.6",
						context_length: 202752,
						max_output_length: 131072,
						input_modalities: ["text"],
						supported_features: ["tools", "reasoning"],
						pricing: {
							prompt: "0.00000035",
							completion: "0.00000171",
							input_cache_read: "0",
							input_cache_write: "0",
						},
					},
				],
			}),
		})

		const models = await getAmbientModels({ apiKey: "test-key", baseUrl: "https://api.ambient.xyz" })

		expect(mockFetch).toHaveBeenCalledWith(
			"https://api.ambient.xyz/v1/models",
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer test-key",
					"Content-Type": "application/json",
				}),
			}),
		)

		expect(models["ambient/large"]).toEqual({
			maxTokens: 131072,
			contextWindow: 202752,
			supportsImages: false,
			supportsPromptCache: true,
			supportsReasoningEffort: true,
			supportsNativeTools: true,
			defaultToolProtocol: "native",
			inputPrice: 0.35,
			outputPrice: 1.71,
			cacheWritesPrice: 0,
			cacheReadsPrice: 0,
			description: "GLM 4.6",
		})
	})

	it("throws on non-200 responses", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 401,
			statusText: "Unauthorized",
			text: async () => "",
		})

		await expect(getAmbientModels()).rejects.toThrow("Failed to fetch Ambient models: HTTP 401 Unauthorized")
	})

	it("includes provider error details from response body for non-200 responses", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: false,
			status: 400,
			statusText: "Bad Request",
			text: async () => JSON.stringify({ error: { message: "Insufficient quota" } }),
		})

		await expect(getAmbientModels()).rejects.toThrow(
			"Failed to fetch Ambient models: HTTP 400 Bad Request - Insufficient quota",
		)
	})

	it("throws when response format is invalid", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: true,
			json: async () => ({ object: "list" }),
		})

		await expect(getAmbientModels()).rejects.toThrow("Failed to fetch Ambient models: Unexpected response format")
	})

	it("throws a clear timeout error when model fetch times out", async () => {
		const timeoutError = new Error("Timed out")
		timeoutError.name = "TimeoutError"
		mockFetch.mockRejectedValueOnce(timeoutError)

		await expect(getAmbientModels({ timeoutMs: 1234 })).rejects.toThrow(
			"Failed to fetch Ambient models: Request timed out after 1234ms",
		)
	})

	it("skips invalid model entries but keeps valid ones", async () => {
		mockFetch.mockResolvedValueOnce({
			ok: true,
			json: async () => ({
				data: [
					{
						id: "ambient/large",
						context_length: 202752,
						max_output_length: 131072,
						input_modalities: ["text"],
						supported_features: ["tools"],
					},
					{
						name: "invalid-model-without-id",
					},
				],
			}),
		})

		const models = await getAmbientModels()

		expect(models).toHaveProperty("ambient/large")
		expect(models).not.toHaveProperty("invalid-model-without-id")
		expect(Object.keys(models)).toHaveLength(1)
	})
})
