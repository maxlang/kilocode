// kilocode_change - new file
import { useCallback, useState } from "react"
import { Checkbox } from "vscrui"
import { VSCodeTextField } from "@vscode/webview-ui-toolkit/react"

import {
	type ProviderSettings,
	type OrganizationAllowList,
	type RouterModels,
	ambientDefaultModelId,
} from "@roo-code/types"

import { useAppTranslation } from "@src/i18n/TranslationContext"
import { VSCodeButtonLink } from "@src/components/common/VSCodeButtonLink"

import { inputEventTransform } from "../transforms"
import { ModelPicker } from "../ModelPicker"

type AmbientProps = {
	apiConfiguration: ProviderSettings
	setApiConfigurationField: (field: keyof ProviderSettings, value: ProviderSettings[keyof ProviderSettings]) => void
	routerModels?: RouterModels
	organizationAllowList: OrganizationAllowList
	modelValidationError?: string
	simplifySettings?: boolean
}

export const Ambient = ({
	apiConfiguration,
	setApiConfigurationField,
	routerModels,
	organizationAllowList,
	modelValidationError,
	simplifySettings,
}: AmbientProps) => {
	const { t } = useAppTranslation()
	const [ambientBaseUrlSelected, setAmbientBaseUrlSelected] = useState(!!apiConfiguration?.ambientBaseUrl)

	const handleInputChange = useCallback(
		<K extends keyof ProviderSettings, E>(
			field: K,
			transform: (event: E) => ProviderSettings[K] = inputEventTransform,
		) =>
			(event: E | Event) => {
				setApiConfigurationField(field, transform(event as E))
			},
		[setApiConfigurationField],
	)

	return (
		<>
			<VSCodeTextField
				value={apiConfiguration?.ambientApiKey || ""}
				type="password"
				onInput={handleInputChange("ambientApiKey")}
				placeholder={t("settings:placeholders.apiKey")}
				className="w-full">
				<label className="block font-medium mb-1">{t("settings:providers.apiKey")}</label>
			</VSCodeTextField>
			<div className="text-sm text-vscode-descriptionForeground -mt-2">
				{t("settings:providers.apiKeyStorageNotice")}
			</div>

			{!apiConfiguration?.ambientApiKey && (
				<VSCodeButtonLink href="https://docs.ambient.xyz" appearance="secondary">
					Get Ambient API Key
				</VSCodeButtonLink>
			)}

			{!simplifySettings && (
				<div>
					<Checkbox
						checked={ambientBaseUrlSelected}
						onChange={(checked: boolean) => {
							setAmbientBaseUrlSelected(checked)
							if (!checked) {
								setApiConfigurationField("ambientBaseUrl", "")
							}
						}}>
						{t("settings:providers.useCustomBaseUrl")}
					</Checkbox>
					{ambientBaseUrlSelected && (
						<VSCodeTextField
							value={apiConfiguration?.ambientBaseUrl || ""}
							type="url"
							onInput={handleInputChange("ambientBaseUrl")}
							placeholder="Default: https://api.ambient.xyz/v1"
							className="w-full mt-1"
						/>
					)}
				</div>
			)}

			<ModelPicker
				apiConfiguration={apiConfiguration}
				setApiConfigurationField={setApiConfigurationField}
				defaultModelId={ambientDefaultModelId}
				modelIdKey="ambientModelId"
				models={routerModels?.ambient ?? {}}
				serviceName="Ambient"
				serviceUrl="https://api.ambient.xyz/v1/models"
				organizationAllowList={organizationAllowList}
				errorMessage={modelValidationError}
				simplifySettings={simplifySettings}
			/>
		</>
	)
}
