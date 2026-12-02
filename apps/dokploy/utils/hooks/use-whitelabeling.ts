import type { webServerSettings } from "@skyline/server/db/schema";

type BrandingConfig = NonNullable<
	(typeof webServerSettings.$inferSelect)["whitelabelingConfig"]
>;

// Skyline has one fixed brand; the old per-instance white-label settings are gone.
export const BRANDING: BrandingConfig = {
	appName: "Skyline",
	appDescription: null,
	logoUrl: null,
	faviconUrl: null,
	customCss: null,
	loginLogoUrl: null,
	supportUrl: null,
	docsUrl: null,
	errorPageTitle: null,
	errorPageDescription: null,
	footerText: null,
	ogImageUrl: null,
	passwordResetGuide: null,
	supportEmail: null,
	logoLightUrl: null,
	loginLogoLightUrl: null,
	faviconLightUrl: null,
	dualModeBranding: false,
};

export function useWhitelabeling() {
	return { config: BRANDING };
}

export function useWhitelabelingPublic() {
	return { config: BRANDING };
}
