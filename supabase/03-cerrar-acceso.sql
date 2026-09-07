-- ============================================================================
--  Criterio Costos — cerrar el acceso público
--
--  Hoy cualquiera con el enlace puede leer y borrar todos los costos, porque
--  las políticas permiten entrar sin credenciales. Esto exige haber iniciado
--  sesión para cualquier operación sobre las diez tablas del esquema.
--
--  ORDEN IMPORTANTE
--  1. Crear el usuario primero:  Authentication -> Users -> Add user
--     (marcá "Auto Confirm User" para que no haga falta confirmar por correo)
--  2. Publicar la versión de la app que pide login.
--  3. Recién entonces correr esto.
--
--  Si lo corrés antes del paso 2, la app deja de funcionar hasta que se
--  publique el login. Para volver atrás está el bloque del final.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
--  1) RLS encendido en las nueve tablas
-- ----------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['temporadas','config','articulos',
                           'precios_tela','precios_avios','precios_perchas',
                           'articulo_telas','articulo_avios','articulo_percha','backups_log']
  LOOP
    EXECUTE format('ALTER TABLE costos.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;


-- ----------------------------------------------------------------------------
--  2) Se borran TODAS las políticas actuales de esas tablas
--     (son las que hoy dejan entrar sin credenciales)
-- ----------------------------------------------------------------------------

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT policyname, tablename
      FROM pg_policies
     WHERE schemaname = 'costos'
  LOOP
    EXECUTE format('DROP POLICY %I ON costos.%I', r.policyname, r.tablename);
    RAISE NOTICE 'quitada la politica % de %', r.policyname, r.tablename;
  END LOOP;
END $$;


-- ----------------------------------------------------------------------------
--  3) Una única política por tabla: hay que estar autenticado
--
--  El rol "anon" (el de la clave que viaja en el navegador sin sesión) deja
--  de tener acceso. Solo "authenticated" entra, y eso requiere haber pasado
--  por la pantalla de login.
-- ----------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['temporadas','config','articulos',
                           'precios_tela','precios_avios','precios_perchas',
                           'articulo_telas','articulo_avios','articulo_percha','backups_log']
  LOOP
    EXECUTE format(
      'CREATE POLICY solo_con_sesion ON costos.%I
         FOR ALL TO authenticated
         USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- La función del aumento masivo también deja de estar al alcance de anon
REVOKE EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) FROM anon;
GRANT  EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) TO authenticated;

-- Y el permiso de uso del esquema
REVOKE USAGE ON SCHEMA costos FROM anon;
GRANT  USAGE ON SCHEMA costos TO authenticated;


-- ----------------------------------------------------------------------------
--  4) Control: tiene que haber 9 políticas, todas para "authenticated"
-- ----------------------------------------------------------------------------

DO $$
DECLARE
  n_total int;
  n_anon  int;
BEGIN
  SELECT count(*) INTO n_total FROM pg_policies WHERE schemaname = 'costos';
  SELECT count(*) INTO n_anon  FROM pg_policies
   WHERE schemaname = 'costos' AND 'anon' = ANY(roles);

  IF n_total <> 10 THEN
    RAISE EXCEPTION 'CANCELADO: quedaron % politicas en vez de 10.', n_total;
  END IF;
  IF n_anon > 0 THEN
    RAISE EXCEPTION 'CANCELADO: % politica(s) siguen dando acceso sin sesion.', n_anon;
  END IF;

  RAISE NOTICE 'Listo: las 10 tablas exigen sesion. El acceso publico quedo cerrado.';
END $$;

COMMIT;


-- ============================================================================
--  PARA VOLVER ATRÁS (solo si algo sale mal y necesitás la app funcionando ya)
--  Descomentá y ejecutá este bloque. Vuelve a dejar todo abierto, así que es
--  una medida de emergencia y de pocos minutos, no algo para dejar puesto.
-- ============================================================================
--
-- DO $$
-- DECLARE t text;
-- BEGIN
--   FOREACH t IN ARRAY ARRAY['temporadas','config','articulos',
--                            'precios_tela','precios_avios','precios_perchas',
--                            'articulo_telas','articulo_avios','articulo_percha','backups_log']
--   LOOP
--     EXECUTE format('DROP POLICY IF EXISTS solo_con_sesion ON costos.%I', t);
--     EXECUTE format('CREATE POLICY abierta ON costos.%I FOR ALL TO anon, authenticated
--                       USING (true) WITH CHECK (true)', t);
--   END LOOP;
-- END $$;
-- GRANT USAGE ON SCHEMA costos TO anon;
-- GRANT EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) TO anon;
