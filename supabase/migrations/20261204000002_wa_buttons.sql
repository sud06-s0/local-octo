-- supabase/migrations/20261204000002_wa_buttons.sql
-- WhatsApp quick-reply buttons on custom templates, and the customer's tapped answer on the contact.
-- buttons: [{ "text": "Great", "action": "review" | "feedback" | "none" }]
alter table public.whatsapp_templates add column if not exists buttons jsonb not null default '[]'::jsonb;
alter table public.contacts add column if not exists reply_text text;
alter table public.contacts add column if not exists replied_at timestamptz;

notify pgrst, 'reload schema';
