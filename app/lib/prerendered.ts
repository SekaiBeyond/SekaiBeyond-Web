import { createContext, useContext, useState } from 'react';
import type { ConContent } from './conContent';
import type { Policy } from './policy';
import type { SiteConfig } from './siteConfig';
import type { UpcomingEvent } from './upcomingEvents';
import type { UwParkingData } from './uwParking';
import type { Venue } from './venues';

export interface PrerenderedValues {
    policy: Policy;
    conContent: ConContent;
    siteConfig: SiteConfig;
    upcomingEvents: UpcomingEvent[];
    uwParking: UwParkingData;
    venues: Venue[];
}

export type PrerenderedData = Partial<PrerenderedValues> & {builtAt: Date};

const PrerenderedContext = createContext<PrerenderedData | null>(null);

export const PrerenderedProvider = PrerenderedContext.Provider;

export function usePrerendered<K extends keyof PrerenderedValues>(key: K): PrerenderedValues[K] | undefined {
    const values: Partial<PrerenderedValues> | null = useContext(PrerenderedContext);
    return values?.[key];
}

export function useInitialNow(): Date {
    const builtAt = useContext(PrerenderedContext)?.builtAt;
    const [initialNow] = useState(() => builtAt ?? new Date());
    return initialNow;
}
