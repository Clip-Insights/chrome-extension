export interface paths {
    "/api/account/login/": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description 400: invalid fields (`errors.<field>`) or an unparseable body (`errors.detail`). 401: wrong email or password (`errors.non_field_errors[0]`), or a rejected Authorization header (`errors.detail`). 403: the email is not verified yet (production only). */
        post: operations["account_login_create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/account/profile/": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["account_profile_retrieve"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/plans/me/": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description The caller's effective plan plus live usage counters. */
        get: operations["plans_me_retrieve"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/videos/summary/": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["videos_summary_create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/videos/chat/": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["videos_chat_create"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        UserLoginRequest: {
            /** Format: email */
            email: string;
            password: string;
        };
        LoginResponse: {
            msg: string;
            token: components["schemas"]["TokenPair"];
        };
        TokenPair: {
            access: string;
            refresh: string;
        };
        LoginBadRequest: components["schemas"]["FieldErrors"] | components["schemas"]["WrappedDetailError"];
        /**
         * @description Validation and login errors on account routes.
         *
         *     {"errors": {"<field>" | "non_field_errors": ["message", ...]}}. Clients show
         *     `errors.non_field_errors[0]` when present, else the first field message.
         */
        FieldErrors: {
            errors: {
                [key: string]: string[];
            };
        };
        /** @description A DRF error re-wrapped by account.renderers.UserRenderer: {"errors": {"detail": "..."}}. */
        WrappedDetailError: {
            errors: components["schemas"]["WrappedDetail"];
        };
        WrappedDetail: {
            detail: string;
        };
        LoginUnauthorized: components["schemas"]["NonFieldErrors"] | components["schemas"]["WrappedDetailError"];
        /** @description A request-level refusal on account routes: {"errors": {"non_field_errors": ["message", ...]}}. */
        NonFieldErrors: {
            errors: components["schemas"]["NonFieldErrorList"];
        };
        NonFieldErrorList: {
            non_field_errors: string[];
        };
        UserProfile: {
            /** Format: email */
            email: string;
            /** Format: uuid */
            readonly id: string;
            name: string;
        };
        MyPlanResponse: {
            plan: components["schemas"]["Plan"];
            usage: components["schemas"]["Usage"];
        };
        /**
         * @description Output only. Every field is always emitted, so mark each one required: the OpenAPI
         *     document would otherwise inherit the model defaults as optional fields.
         */
        Plan: {
            /** @description Sync extension notes, screenshots, summaries and key points to the server */
            cloud_sync: boolean;
            /** Format: int64 */
            daily_chat_messages: number;
            /** Format: int64 */
            daily_summaries: number;
            description: string;
            /** Format: int64 */
            max_chat_query_chars: number;
            /** Format: int64 */
            max_file_size_mb: number;
            /** Format: int64 */
            max_note_chars: number;
            /** Format: int64 */
            max_notes_per_video: number;
            /** Format: int64 */
            max_screenshots_per_video: number;
            /** Format: double */
            monthly_price_usd: number;
            name: string;
            slug: string;
            /** Format: int64 */
            storage_limit_mb: number;
            /**
             * Format: int64
             * @description Max transcript tokens sent per AI request (video token limit)
             */
            transcript_token_budget: number;
        };
        Usage: {
            chat: components["schemas"]["UsageCounter"];
            summary: components["schemas"]["UsageCounter"];
        };
        UsageCounter: {
            limit: number;
            /** @description max(0, limit - used) */
            remaining: number;
            /**
             * Format: date-time
             * @description UTC ISO-8601 (`+00:00`) moment the oldest counted use leaves the rolling 24-hour window; null when nothing is counted.
             */
            resets_at: string | null;
            used: number;
        };
        /** @description DRF's default error body, e.g. a 401 on a route without UserRenderer. */
        DetailError: {
            detail: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    account_login_create: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UserLoginRequest"];
                "application/x-www-form-urlencoded": components["schemas"]["UserLoginRequest"];
                "multipart/form-data": components["schemas"]["UserLoginRequest"];
            };
        };
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginResponse"];
                };
            };
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginBadRequest"];
                };
            };
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LoginUnauthorized"];
                };
            };
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NonFieldErrors"];
                };
            };
        };
    };
    account_profile_retrieve: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UserProfile"];
                };
            };
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WrappedDetailError"];
                };
            };
        };
    };
    plans_me_retrieve: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["MyPlanResponse"];
                };
            };
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DetailError"];
                };
            };
        };
    };
    videos_summary_create: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description No response body */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    videos_chat_create: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description No response body */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
}
