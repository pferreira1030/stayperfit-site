-- StayPerfit — ficheiros (fotos) fora da base de dados, para a app ficar leve.
-- checkins: fotos de progresso dos check-ins (privado; pasta = id do aluno; o aluno vê as suas, o PT/gestor vê todas)
-- receitas: imagens das receitas (público para leitura; só gestores escrevem)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('checkins', 'checkins', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('receitas', 'receitas', true,  5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists checkins_own on storage.objects;
create policy checkins_own on storage.objects for all to authenticated
  using (bucket_id = 'checkins' and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()))
  with check (bucket_id = 'checkins' and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()));

drop policy if exists receitas_admin on storage.objects;
create policy receitas_admin on storage.objects for all to authenticated
  using (bucket_id = 'receitas' and public.is_admin())
  with check (bucket_id = 'receitas' and public.is_admin());
