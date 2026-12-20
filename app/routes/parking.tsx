import type { Route } from "./+types/parking";
import { readForPrerender } from "~/lib/prerender.server";
import { PrerenderedProvider } from "~/lib/prerendered";
import { pageMeta } from "~/lib/seo";
import { ParkingGuide } from "~/pages/parking";

export function meta({}: Route.MetaArgs) {
    return pageMeta({
        title: "Parking Guide | Sekai Beyond ✨ 彼世界",
        description: "Where to park for Sekai Beyond events on the University of Washington campus in Seattle, with the closest lots to each venue.",
        path: "/parking",
    });
}

export function loader() {
    return readForPrerender("uwParking", "venues");
}

export function clientLoader() {
    return null;
}

export default function Parking({loaderData}: Route.ComponentProps) {
    return (
        <PrerenderedProvider value={loaderData}>
            <ParkingGuide/>
        </PrerenderedProvider>
    );
}
