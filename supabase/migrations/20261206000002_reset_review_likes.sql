-- supabase/migrations/20261206000002_reset_review_likes.sql
-- Clear review-page chips made before the AI knew what each business does,
-- so they are written again from the Google categories, Business page details and reviews.
update public.businesses set review_likes = null;
