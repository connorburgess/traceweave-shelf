import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
// Latin letters only. Text in other alphabets uses the device's own fonts: with the other font files listed
// here, the browser would fetch one the first time such a letter appeared, after the page had loaded.
import "@fontsource/archivo/latin-800.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-sans/latin-700.css";
import "./globals.css";

/** Chrome asks for the tab icon again whenever the address changes, as it does for every Shelf tab, so the icons are in the page. Read at build time. */
const icon = (name: string, type: string) => `data:${type};base64,${fs.readFileSync(path.join(process.cwd(), "public/brand", name)).toString("base64")}`;

export const metadata: Metadata = {
  // No title here: ShelfApp renders the <title> so it can follow the selected tab.
  description:
    "Static, local-first browser workspace for signing exact bytes, verifying Traceweave registration bundles, and comparing token or text fingerprints offline.",
  icons: {
    icon: [
      { url: icon("favicon.svg", "image/svg+xml"), type: "image/svg+xml" },
      { url: icon("favicon-32.png", "image/png"), sizes: "32x32", type: "image/png" },
    ],
    apple: "/brand/favicon-180.png",
  },
};

const themeInitScript = `
(function() {
  try {
    var saved = localStorage.getItem('tw_shelf_theme');
    var theme = saved === 'dark' || saved === 'light'
      ? saved
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
