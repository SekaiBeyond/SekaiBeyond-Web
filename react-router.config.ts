import { copyFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "@react-router/dev/config";

export default {
    // No server: this ships as static files on Firebase Hosting.
    ssr: false,
    // The public pages (the ones in public/sitemap.xml) are rendered to HTML at
    // build time, so crawlers get their title, description and canonical link
    // without running any JavaScript. Every other route is served the SPA
    // fallback, __spa-fallback.html (see the rewrites in firebase.json).
    prerender: ["/", "/con", "/parking", "/policy", "/support"],
    // Hosting answers any path no file or rewrite matches with 404.html and a
    // real 404 status. Making it the SPA fallback lets the router show its
    // not-found page (marked noindex) instead of a soft 404 on the home page.
    buildEnd({reactRouterConfig}) {
        const client = join(reactRouterConfig.buildDirectory, "client");
        copyFileSync(join(client, "__spa-fallback.html"), join(client, "404.html"));
    },
} satisfies Config;
