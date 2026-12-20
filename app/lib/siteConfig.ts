import { doc, type DocumentData, getDoc } from 'firebase/firestore';
import { createValueCache } from './collectionCache';
import { getFirebaseDb } from './firebase';
import { usePrerendered } from './prerendered';

export const SOCIAL_LINK_KEYS = ['discord', 'instagram', 'bilibili', 'xiaohongshu', 'linkedin', 'github'] as const;
export type SocialLinkKey = typeof SOCIAL_LINK_KEYS[number];
export type SocialLinks = Record<SocialLinkKey, string>;

export const SOCIAL_LINK_NAMES: Record<SocialLinkKey, {en: string; zh: string}> = {
    discord: {en: 'Discord', zh: 'Discord'},
    instagram: {en: 'Instagram', zh: 'Instagram'},
    bilibili: {en: 'Bilibili', zh: '哔哩哔哩'},
    xiaohongshu: {en: 'Xiaohongshu', zh: '小红书'},
    linkedin: {en: 'LinkedIn', zh: '领英'},
    github: {en: 'GitHub', zh: 'GitHub'},
};

const NO_SOCIAL_LINKS: SocialLinks = {
    discord: '',
    instagram: '',
    bilibili: '',
    xiaohongshu: '',
    linkedin: '',
    github: '',
};

export interface TeamMemberConfig {
    id: string;
    uid?: string;
    name: string;
    nameCn: string;
    role: string;
    roleCn: string;
    imageUrl: string;
    isHonorary?: boolean;
    useAccountRole?: boolean;
    useAccountPhoto?: boolean;
}

export interface SiteConfig {
    teamMembers: TeamMemberConfig[];
    contactEmail: string;
    socialLinks: SocialLinks;
    senderPrefix: string;
}

const DEFAULT_CONFIG: SiteConfig = {
    teamMembers: [],
    contactEmail: '',
    socialLinks: NO_SOCIAL_LINKS,
    senderPrefix: '',
};

export const readSiteConfig = (data: DocumentData | undefined): SiteConfig => ({
    teamMembers: data?.teamMembers ?? [],
    contactEmail: data?.contactEmail ?? '',
    socialLinks: {...NO_SOCIAL_LINKS, ...data?.socialLinks},
    senderPrefix: data?.senderPrefix ?? '',
});

const cache = createValueCache<SiteConfig>('site config', async () => {
    const snap = await getDoc(doc(getFirebaseDb(), 'config', 'main'));
    return readSiteConfig(snap.data());
}, DEFAULT_CONFIG);

export function useSiteConfig(): {
    config: SiteConfig;
    loading: boolean;
    failed: boolean;
    refresh: () => Promise<void>;
} {
    const {value: config, loading, error, refresh} = cache.useValue(true, usePrerendered('siteConfig'));
    return {config, loading, failed: error !== null, refresh};
}
