-- ============================================================================
--  Criterio Costos — leer sin usuario, modificar solo con usuario
--
--  Hoy cualquiera con la clave pública (la que va dentro del código de todas
--  las apps) puede leer, cambiar y BORRAR los costos. Esto deja:
--
--    LEER        abierto, como hoy. Talleres, Pedidos, Ventas y el Local
--                siguen leyendo Costos sin cambiarles nada.
--    MODIFICAR   solo con sesión iniciada Y con un correo de la lista de
--                abajo (hoy: talleres@criterio.com). Los usuarios del local
--                (encargada, lectura, stock) tienen sesión pero no están en
--                la lista: pueden leer, no modificar.
--    EXCEPCIONES
--      · El backup diario sigue pudiendo anotar en backups_log sin usuario.
--      · El botón "mandar a costos" del local usa la función
--        public.poner_precio_criterio, que corre con permisos propios y
--        controla adentro que sea gerencia. No depende de esto.
--
--  Para sumar a alguien más a la lista: editar el ARRAY de costos.puede_editar()
--  y volver a correr solo ese CREATE OR REPLACE.
--
--  Si se crea una tabla nueva en el esquema costos, volver a correr este
--  archivo entero para que también quede protegida.
--
--  Todo va en una transacción: si el control final falla, no queda nada a medias.
--  Al final hay un bloque comentado para volver atrás en segundos.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
--  1) Quién puede modificar
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION costos.puede_editar() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT lower(coalesce(auth.jwt() ->> 'email', '')) = ANY (ARRAY[
    'talleres@criterio.com'
  ])
$$;
REVOKE ALL ON FUNCTION costos.puede_editar() FROM public, anon;
GRANT EXECUTE ON FUNCTION costos.puede_editar() TO authenticated;


-- ----------------------------------------------------------------------------
--  2) Permisos de base: todos leen, nadie modifica
--     (abarca también las vistas: precio_articulo, costo_articulo)
--     TRUNCATE se quita siempre porque ignora las políticas de seguridad.
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA costos TO anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA costos FROM anon, authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA costos TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA costos TO anon, authenticated;

-- El aumento masivo de confección: solo con sesión (y las políticas de abajo
-- deciden si ese usuario puede modificar).
REVOKE EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) FROM public, anon;
GRANT  EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) TO authenticated;


-- ----------------------------------------------------------------------------
--  3) Políticas, tabla por tabla
--     Se borran las actuales (las que hoy dejan hacer todo sin usuario) y se
--     ponen cuatro: leer para todos; agregar, cambiar y borrar para la lista.
-- ----------------------------------------------------------------------------
DO $$
DECLARE r record; t text;
BEGIN
  FOR r IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'costos' LOOP
    EXECUTE format('DROP POLICY %I ON costos.%I', r.policyname, r.tablename);
    RAISE NOTICE 'quitada la politica % de %', r.policyname, r.tablename;
  END LOOP;

  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'costos' AND c.relkind IN ('r','p')
  LOOP
    EXECUTE format('ALTER TABLE costos.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY leer    ON costos.%I FOR SELECT TO anon, authenticated USING (true)', t);
    EXECUTE format('CREATE POLICY agregar ON costos.%I FOR INSERT TO authenticated WITH CHECK (costos.puede_editar())', t);
    EXECUTE format('CREATE POLICY cambiar ON costos.%I FOR UPDATE TO authenticated USING (costos.puede_editar()) WITH CHECK (costos.puede_editar())', t);
    EXECUTE format('CREATE POLICY borrar  ON costos.%I FOR DELETE TO authenticated USING (costos.puede_editar())', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON costos.%I TO authenticated', t);
  END LOOP;
END $$;

-- El backup diario anota su resultado sin usuario
CREATE POLICY backup_anota ON costos.backups_log FOR INSERT TO anon WITH CHECK (true);
GRANT INSERT ON costos.backups_log TO anon;


-- ----------------------------------------------------------------------------
--  4) Control: si algo no quedó como debe, se cancela todo
-- ----------------------------------------------------------------------------
DO $$
DECLARE r record; malas int := 0;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname, c.relkind, c.relrowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'costos' AND c.relkind IN ('r','p','v','m')
  LOOP
    IF NOT has_table_privilege('anon', r.oid, 'SELECT') THEN
      RAISE WARNING '% no se puede leer sin usuario', r.relname; malas := malas + 1;
    END IF;
    IF has_table_privilege('anon', r.oid, 'UPDATE') OR has_table_privilege('anon', r.oid, 'DELETE')
       OR has_table_privilege('anon', r.oid, 'TRUNCATE')
       OR (r.relname <> 'backups_log' AND has_table_privilege('anon', r.oid, 'INSERT')) THEN
      RAISE WARNING '% todavia se puede modificar sin usuario', r.relname; malas := malas + 1;
    END IF;
    IF r.relkind IN ('r','p') AND NOT r.relrowsecurity THEN
      RAISE WARNING '% quedo sin seguridad por filas', r.relname; malas := malas + 1;
    END IF;
  END LOOP;
  IF malas > 0 THEN
    RAISE EXCEPTION 'CANCELADO: % problema(s), mirá los avisos de arriba. No se cambió nada.', malas;
  END IF;
  RAISE NOTICE 'Listo: se lee sin usuario, se modifica solo con usuario de la lista.';
END $$;

COMMIT;

-- Resumen para mirar (es lo que muestra el editor de Supabase al terminar)
SELECT c.relname AS tabla,
       CASE c.relkind WHEN 'v' THEN 'vista' ELSE 'tabla' END AS tipo,
       has_table_privilege('anon', c.oid, 'SELECT') AS sin_usuario_lee,
       (has_table_privilege('anon', c.oid, 'UPDATE') OR has_table_privilege('anon', c.oid, 'DELETE')) AS sin_usuario_modifica,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'costos' AND p.tablename = c.relname) AS politicas
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'costos' AND c.relkind IN ('r','p','v','m')
 ORDER BY 2, 1;


-- ============================================================================
--  PARA VOLVER ATRÁS (solo si algo sale mal y hace falta la app andando ya)
--  Deja todo abierto como estaba antes: es de emergencia, no para dejarlo.
--  Seleccioná desde "DO" hasta el final, quitale los "-- " y ejecutá.
-- ============================================================================
--
-- DO $$
-- DECLARE t text;
-- BEGIN
--   FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--             WHERE n.nspname = 'costos' AND c.relkind IN ('r','p') LOOP
--     EXECUTE format('DROP POLICY IF EXISTS leer    ON costos.%I', t);
--     EXECUTE format('DROP POLICY IF EXISTS agregar ON costos.%I', t);
--     EXECUTE format('DROP POLICY IF EXISTS cambiar ON costos.%I', t);
--     EXECUTE format('DROP POLICY IF EXISTS borrar  ON costos.%I', t);
--     EXECUTE format('CREATE POLICY abierta ON costos.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true)', t);
--   END LOOP;
-- END $$;
-- DROP POLICY IF EXISTS backup_anota ON costos.backups_log;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA costos TO anon, authenticated;
-- GRANT EXECUTE ON FUNCTION costos.aumentar_confeccion(uuid, numeric) TO anon;
