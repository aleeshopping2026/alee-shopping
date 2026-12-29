-- Run after account-profile-schema.sql and country-marketplace-migration.sql.
-- Stores the city used for PayHere checkout in the private account profile.
alter table public.alee_profiles add column if not exists city text;
