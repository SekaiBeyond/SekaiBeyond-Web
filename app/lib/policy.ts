import { doc, type DocumentData, getDoc } from 'firebase/firestore';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { createValueCache, toDate } from './collectionCache';
import { getFirebaseDb } from './firebase';
import { usePrerendered } from './prerendered';

export interface Policy {
    contentEn: string;
    contentCn: string;
    updatedAt: Date | null;
}

const EMPTY_POLICY: Policy = {contentEn: '', contentCn: '', updatedAt: null};

export const readPolicy = (data: DocumentData | undefined): Policy => ({
    contentEn: data?.contentEn ?? '',
    contentCn: data?.contentCn ?? '',
    updatedAt: toDate(data?.updatedAt),
});

const cache = createValueCache<Policy>('policy', async () => {
    const snap = await getDoc(doc(getFirebaseDb(), 'policy', 'main'));
    return readPolicy(snap.data());
}, EMPTY_POLICY);

export function usePolicy(): {policy: Policy; loading: boolean; failed: boolean; refresh: () => Promise<void>} {
    const {value: policy, loading, error, refresh} = cache.useValue(true, usePrerendered('policy'));
    return {policy, loading, failed: error !== null, refresh};
}

const POLICY_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'del', 'img'],
    allowedAttributes: {
        a: ['href', 'title'],
        img: ['src', 'alt', 'title'],
        th: ['align'],
        td: ['align'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
};

export const renderPolicyMarkdown = (content: string): string =>
    sanitizeHtml(marked.parse(content, {async: false, gfm: true, breaks: true}), POLICY_SANITIZE_OPTIONS);
