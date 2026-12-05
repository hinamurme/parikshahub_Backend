ALTER TABLE "identity"."Role"
  ADD COLUMN "panelName" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "identity"."Permission"
  ADD COLUMN "module" TEXT NOT NULL DEFAULT 'General';

UPDATE "identity"."Permission"
SET "module" = initcap(split_part(replace("code", ':', '.'), '.', 1));

ALTER TABLE "identity"."UserRole"
  ADD COLUMN "assignedBy" TEXT;