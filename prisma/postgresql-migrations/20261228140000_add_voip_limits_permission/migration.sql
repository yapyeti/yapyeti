-- Apart from `limits`, and only added: the version before refuses the limits with a field that it does not know,
-- and goes on working with this column there.
ALTER TABLE "VoipSetting" ADD COLUMN "limitsPermission" JSONB;
