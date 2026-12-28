-- Bucket PRIVADO para documentos e fotografias.
-- Sem políticas em storage.objects: anon/authenticated não leem nem escrevem.
-- Uploads usam signed upload URLs geradas pelas Functions; leituras usam signed URLs curtas.
-- Caminho dos objetos: {application_id}/{kind}.{ext}

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'applications-private',
  'applications-private',
  false,
  8388608,
  array['image/jpeg', 'image/png', 'application/pdf']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
