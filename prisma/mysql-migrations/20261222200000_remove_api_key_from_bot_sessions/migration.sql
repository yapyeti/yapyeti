-- Typebot sessions used to keep a copy of an API key. Nothing reads it.
UPDATE `IntegrationSession` SET `parameters` = JSON_REMOVE(`parameters`, '$.apiKey')
WHERE JSON_CONTAINS_PATH(`parameters`, 'one', '$.apiKey');
