import { readConContent } from './conContent';
import { readPolicy } from './policy';
import type { PrerenderedData, PrerenderedValues } from './prerendered';
import { readSiteConfig } from './siteConfig';
import { readUpcomingEvent } from './upcomingEvents';
import { readUwParking } from './uwParking';
import { readVenue } from './venues';

interface FirestoreValue {
    nullValue?: null;
    booleanValue?: boolean;
    integerValue?: string;
    doubleValue?: number;
    timestampValue?: string;
    stringValue?: string;
    arrayValue?: {values?: FirestoreValue[]};
    mapValue?: {fields?: FirestoreFields};
}

type FirestoreFields = Record<string, FirestoreValue>;

interface FirestoreDocument {
    name: string;
    fields?: FirestoreFields;
}

const readValue = (value: FirestoreValue): unknown => {
    if (value.integerValue !== undefined) return Number(value.integerValue);
    if (value.timestampValue !== undefined) return new Date(value.timestampValue);
    if (value.arrayValue) return (value.arrayValue.values ?? []).map(readValue);
    if (value.mapValue) return readFields(value.mapValue.fields);
    return value.stringValue ?? value.booleanValue ?? value.doubleValue ?? null;
};

const readFields = (fields: FirestoreFields = {}): Record<string, unknown> =>
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, readValue(value)]));

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const ACCESS_TOKEN = EMULATOR_HOST ? 'owner' : process.env.FIRESTORE_ACCESS_TOKEN;
const DOCUMENTS_URL = `${EMULATOR_HOST ? `http://${EMULATOR_HOST}` : 'https://firestore.googleapis.com'}/v1/projects/${
    import.meta.env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;

async function request(path: string, init?: RequestInit): Promise<Response> {
    const response = await fetch(DOCUMENTS_URL + path, {
        ...init,
        headers: {Authorization: `Bearer ${ACCESS_TOKEN}`},
    });
    if (!response.ok && response.status !== 404) {
        throw new Error(`Reading ${path} from Firestore failed (${response.status}): ${await response.text()}`);
    }
    return response;
}

async function getPublicDoc(path: string): Promise<Record<string, unknown> | undefined> {
    const response = await request(`/${path}`);
    if (response.status === 404) return undefined;
    return readFields((await response.json() as FirestoreDocument).fields);
}

async function queryPublicDocs(structuredQuery: object) {
    const response = await request(':runQuery', {method: 'POST', body: JSON.stringify({structuredQuery})});
    return (await response.json() as {document?: FirestoreDocument}[]).flatMap(({document}) => document ? [{
        id: document.name.slice(document.name.lastIndexOf('/') + 1),
        data: () => readFields(document.fields),
    }] : []);
}

const PUBLIC_READERS: { [K in keyof PrerenderedValues]: () => Promise<PrerenderedValues[K]> } = {
    policy: async () => readPolicy(await getPublicDoc('policy/main')),
    conContent: async () => readConContent(await getPublicDoc('conContent/main')),
    siteConfig: async () => readSiteConfig(await getPublicDoc('config/main')),
    upcomingEvents: async () => (await queryPublicDocs({
        from: [{collectionId: 'upcomingEvents'}],
        where: {fieldFilter: {field: {fieldPath: 'published'}, op: 'EQUAL', value: {booleanValue: true}}},
        orderBy: [{field: {fieldPath: 'startAt'}}],
    })).map(readUpcomingEvent),
    uwParking: async () => ({
        ...readUwParking(await getPublicDoc('uwParking/current')),
        walking: {},
        outlines: {},
    }),
    venues: async () => (await queryPublicDocs({from: [{collectionId: 'venues'}]})).map(readVenue),
};

let warned = false;

export async function readForPrerender(...keys: (keyof PrerenderedValues)[]): Promise<PrerenderedData | null> {
    if (import.meta.env.DEV) return null;
    if (!ACCESS_TOKEN) {
        if (!warned) {
            console.warn('FIRESTORE_ACCESS_TOKEN is not set, so /policy, /con and /parking are prerendered without their '
                + 'content. Before a deploy, set it to the output of `gcloud auth print-access-token`.');
        }
        warned = true;
        return null;
    }
    const entries = await Promise.all(keys.map(async key => [key, await PUBLIC_READERS[key]()] as const));
    return {...Object.fromEntries(entries), builtAt: new Date()};
}
