-- Stop public listing of object metadata in public media buckets.
-- Public object URLs continue to work. Existing INSERT/UPDATE/DELETE policies
-- remain in place, so uploads and authorized cleanup are preserved.
begin;

drop policy if exists "Anyone can read ALEE notification images" on storage.objects;
drop policy if exists "Anyone can view Feed photos" on storage.objects;
drop policy if exists "Anyone can read platform post images" on storage.objects;
drop policy if exists "Public can view product comment photos" on storage.objects;
drop policy if exists "Anyone can view seller reel videos" on storage.objects;
drop policy if exists "Anyone can read seller photos" on storage.objects;

commit;