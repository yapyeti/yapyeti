-- Typebot sessions used to keep a copy of an API key. Nothing reads it.
UPDATE "IntegrationSession" SET "parameters" = "parameters" - 'apiKey'
WHERE jsonb_typeof("parameters") = 'object' AND "parameters" ? 'apiKey';
