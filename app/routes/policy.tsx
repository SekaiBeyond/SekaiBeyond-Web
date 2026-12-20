import type { Route } from "./+types/policy";
import { readForPrerender } from "~/lib/prerender.server";
import { PrerenderedProvider } from "~/lib/prerendered";
import { pageMeta } from "~/lib/seo";
import { PolicyPage } from "~/pages/policy";

export function meta({}: Route.MetaArgs) {
    return pageMeta({
        title: "Policy | Sekai Beyond",
        description: "Sekai Beyond's policies and terms.",
        path: "/policy",
    });
}

export function loader() {
    return readForPrerender("policy");
}

export function clientLoader() {
    return null;
}

export default function Policy({loaderData}: Route.ComponentProps) {
    return (
        <PrerenderedProvider value={loaderData}>
            <PolicyPage/>
        </PrerenderedProvider>
    );
}
