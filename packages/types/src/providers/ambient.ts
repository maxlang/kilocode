// kilocode_change - new file
import type { ModelInfo } from "../model.js"

export const AMBIENT_DEFAULT_BASE_URL = "https://api.ambient.xyz/v1"

export const ambientDefaultModelId = "ambient/large"

export const ambientDefaultModelInfo: ModelInfo = {
	maxTokens: 131_072,
	contextWindow: 202_752,
	supportsImages: false,
	supportsPromptCache: false,
	supportsReasoningEffort: true,
	supportsNativeTools: true,
	defaultToolProtocol: "native",
	inputPrice: 0.35,
	outputPrice: 1.71,
	description: "GLM 4.6 via Ambient",
}
