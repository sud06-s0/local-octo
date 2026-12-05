-- supabase/migrations/20261205000001_client_template_read.sql
-- Client logins could only read their own business's WhatsApp templates, so a template the agency
-- made in another business (set as default for all, or picked for this business) was hidden from them
-- and their Messaging preview fell back to the standard text, though the right template was sent.
-- Now they can also read the default templates and the ones their business picked.
-- Safe to run more than once.

drop policy if exists "wa templates: members read" on public.whatsapp_templates;
create policy "wa templates: members read" on public.whatsapp_templates
  for select to authenticated
  using (
    public.is_member(business_id)
    or public.is_agency()
    or is_default
    or exists (
      select 1 from public.businesses b
      where public.is_member(b.id)
        and whatsapp_templates.id::text in (
          b.messaging->>'waTemplateId',
          b.messaging->>'waSecondTemplateId',
          b.messaging->>'waFollowUpTemplateId'
        )
    )
  );

notify pgrst, 'reload schema';
