# Control automático de sensores de frío (cada 10 minutos)

Sin esto no salen los avisos de "sensor sin señal". Los demás avisos funcionan igual.

## 1. Crear la clave (PowerShell)

Queda copiada en el portapapeles, sin mostrarse. No la pegues en ningún chat.

```powershell
Set-Clipboard ([guid]::NewGuid().ToString("N"))
```

## 2. Cargarla en Vercel

Proyecto → Settings → Environment Variables → agregar `SENSORES_CRON_SECRET`
(Production), pegar la clave y guardar. Después: Deployments → el último →
"..." → Redeploy.

## 3. Programarlo en Supabase

Supabase → SQL Editor → pegar esto, reemplazar `PEGAR_CLAVE` por la clave
(dejando `Bearer ` adelante y las comillas) y apretar Run.

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'truckguard-sensores-frio',
  '*/10 * * * *',
  $$
  select net.http_get(
    url := 'https://truckguard.praxisinteligencia.com/api/cron/sensores-frio',
    headers := jsonb_build_object('Authorization', 'Bearer PEGAR_CLAVE'),
    timeout_milliseconds := 30000
  );
  $$
);
```

## 4. Comprobar

A los 10 minutos, en la pantalla Calidad no tiene que aparecer el cartel
"El control automático de sensores no está corriendo".

Si sigue apareciendo, en Supabase:

```sql
select status_code, content, created from net._http_response order by created desc limit 5;
```

401 = la clave no coincide o falta el redeploy. 200 = funciona.
