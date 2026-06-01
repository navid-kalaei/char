/**
 * Request types for the `/api/translate` endpoints (translate.js).
 * Each provider responds with translated text (JSON string or plain text).
 * Declaration-only.
 */

/** POST `/api/translate/libre`, `/lingva`, `/deepl`, `/deeplx`, `/bing`, `/google`. */
export interface TranslateRequest {
    text: string;
    /** Target language code. */
    lang: string;
}

/** POST `/api/translate/deepl` (optional pro endpoint selector). */
export interface DeeplTranslateRequest extends TranslateRequest {
    endpoint?: 'pro' | string;
}

/** POST `/api/translate/yandex`: translates an array of chunks. */
export interface YandexTranslateRequest {
    chunks: string[];
    lang: string;
}

/** POST `/api/translate/onering` */
export interface OneRingTranslateRequest {
    text: string;
    from_lang: string;
    to_lang: string;
}
