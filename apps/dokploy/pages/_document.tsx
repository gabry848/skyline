import { Head, Html, Main, NextScript } from "next/document";

const TITLE = "Skyline";
const DESCRIPTION = "Personal self-hosted deployment platform.";

export default function Document() {
	return (
		<Html lang="en" className="font-sans">
			<Head>
				<title>{TITLE}</title>
				<meta name="description" content={DESCRIPTION} />
				<meta property="og:title" content={TITLE} />
				<meta property="og:description" content={DESCRIPTION} />
				<link rel="icon" type="image/svg+xml" href="/icon.svg" />
			</Head>
			<body className="flex h-full w-full flex-col font-sans">
				<Main />
				<NextScript />
			</body>
		</Html>
	);
}
