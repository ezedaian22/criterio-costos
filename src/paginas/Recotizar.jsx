import React, { useState, useEffect } from 'react'
import { sb, fmt, guardar } from '../lib/nucleo.js'
import { EditInline } from '../componentes.jsx'

// Todo lo que falta recotizar de una temporada, en una sola pantalla: telas,
// avíos, perchas, confecciones y el corte. Se llega tocando el cartel "Falta
// recotizar" de Artículos.
//
// Las filas se fijan al entrar: lo que se va resolviendo queda en la lista con
// su ✓, para ver el avance y lo que se acaba de hacer. Al salir y volver a
// entrar ya no aparece.
//
// Cada grupo va de lo más usado a lo menos usado: una tela que está en 29
// artículos mueve más precios que una que está en uno. Lo que no usa ningún
// artículo de la temporada va al final, marcado, para despacharlo con un OK.

const GRUPOS = [
  { clave: 'telas',   tabla: 'precios_tela',    rel: 'articulo_telas',  campo: 'precio_tela_id',   titulo: 'Telas',   icono: '🧵' },
  { clave: 'avios',   tabla: 'precios_avios',   rel: 'articulo_avios',  campo: 'precio_avio_id',   titulo: 'Avíos',   icono: '🪡' },
  { clave: 'perchas', tabla: 'precios_perchas', rel: 'articulo_percha', campo: 'precio_percha_id', titulo: 'Perchas', icono: '🧲' },
]

// PostgREST corta en 1000 filas por pedido: se piden de a tandas hasta el final
async function todas(armarConsulta) {
  let filas = [], desde = 0
  for (;;) {
    const { data, error } = await armarConsulta().range(desde, desde + 999)
    if (error || !data) break
    filas = filas.concat(data)
    if (data.length < 1000) break
    desde += 1000
  }
  return filas
}

export function RecotizarPage({ temporada, onConfig, onVolver }) {
  const [filas, setFilas] = useState(null)        // { telas:[], avios:[], perchas:[], confeccion:[] }
  const [corte, setCorte] = useState(null)        // { precio, hecho } o null si no estaba pendiente
  const [editando, setEditando] = useState(null)  // 'grupo:id'
  const [busqueda, setBusqueda] = useState('')
  const [ocultarHechos, setOcultarHechos] = useState(false)
  const cerrada = !!temporada.cerrada

  useEffect(() => { cargar() }, [temporada.id])

  async function cargar() {
    const resultado = {}
    for (const g of GRUPOS) {
      const [{ data: pendientes }, relaciones] = await Promise.all([
        sb.schema('costos').from(g.tabla).select('*').eq('temporada_id', temporada.id).eq('actualizado', false),
        todas(() => sb.schema('costos').from(g.rel).select(`articulo_id,${g.campo},articulos!inner(temporada_id)`)
          .eq('articulos.temporada_id', temporada.id)),
      ])
      const uso = {}
      relaciones.forEach(r => { (uso[r[g.campo]] ??= new Set()).add(r.articulo_id) })
      resultado[g.clave] = (pendientes || [])
        .map(p => ({ ...p, uso: uso[p.id]?.size || 0, hecho: false }))
        .sort((a, b) => b.uso - a.uso || a.nombre.localeCompare(b.nombre))
    }
    const { data: arts } = await sb.schema('costos').from('articulos')
      .select('id,codigo,descripcion,confeccion').eq('temporada_id', temporada.id).eq('confeccion_actualizada', false)
    resultado.confeccion = (arts || [])
      .map(a => ({ ...a, hecho: false }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo, 'es', { numeric: true }))
    // El corte se lee de la base y no de lo que la app ya tenía en memoria: si
    // se cambió desde otra computadora, o desde Config en otra pestaña, la
    // config en memoria puede estar vieja y el corte no aparecía en la lista.
    const { data: cfg } = await sb.schema('costos').from('config').select('*').eq('temporada_id', temporada.id).maybeSingle()
    setFilas(resultado)
    setCorte(cfg?.corte_actualizado === false ? { id: cfg.id, precio: cfg.precio_corte, hecho: false } : null)
  }

  const marcarFila = (grupo, id, cambios) =>
    setFilas(f => ({ ...f, [grupo]: f[grupo].map(x => x.id === id ? { ...x, ...cambios, hecho: true } : x) }))

  // ── Telas, avíos y perchas ──
  async function guardarInsumo(g, fila, valor) {
    const precio = Number(valor)
    if (valor === '' || isNaN(precio)) return
    if (!await guardar(sb.schema('costos').from(g.tabla).update({ precio, actualizado: true }).eq('id', fila.id),
      `el precio de ${fila.nombre}`)) return
    marcarFila(g.clave, fila.id, { precio }); setEditando(null)
  }
  async function okInsumo(g, fila) {
    if (!await guardar(sb.schema('costos').from(g.tabla).update({ actualizado: true }).eq('id', fila.id),
      `la revisión de ${fila.nombre}`)) return
    marcarFila(g.clave, fila.id, {})
  }

  // ── Confección ──
  async function guardarConfeccion(fila, valor) {
    const confeccion = valor === '' ? 0 : Number(valor)
    if (isNaN(confeccion)) return
    if (!await guardar(sb.schema('costos').from('articulos').update({ confeccion, confeccion_actualizada: true }).eq('id', fila.id),
      `la confección de ${fila.codigo}`)) return
    marcarFila('confeccion', fila.id, { confeccion }); setEditando(null)
  }
  async function okConfeccion(fila) {
    if (!await guardar(sb.schema('costos').from('articulos').update({ confeccion_actualizada: true }).eq('id', fila.id),
      `la revisión de ${fila.codigo}`)) return
    marcarFila('confeccion', fila.id, {})
  }

  // ── Corte (vive en config: hay que avisar arriba para que toda la app lo vea) ──
  async function guardarCorte(valor, soloOk) {
    if (!corte?.id) return
    if (!soloOk && (valor === '' || isNaN(Number(valor)))) return
    const cambios = soloOk ? { corte_actualizado: true } : { precio_corte: Number(valor), corte_actualizado: true }
    if (!await guardar(sb.schema('costos').from('config').update(cambios).eq('id', corte.id), 'el precio de corte')) return
    const { data } = await sb.schema('costos').from('config').select('*').eq('id', corte.id).single()
    if (!data) return
    onConfig && onConfig(data)
    setCorte({ precio: data.precio_corte, hecho: true }); setEditando(null)
  }

  if (!filas) return <div className="page"><div className="loading">⏳ Cargando lo que falta recotizar...</div></div>

  const t = busqueda.trim().toLowerCase()
  const coincide = (...textos) => !t || textos.some(x => String(x || '').toLowerCase().includes(t))
  const visible = f => !(ocultarHechos && f.hecho)

  const total = GRUPOS.reduce((s, g) => s + filas[g.clave].length, 0) + filas.confeccion.length + (corte ? 1 : 0)
  const hechos = GRUPOS.reduce((s, g) => s + filas[g.clave].filter(f => f.hecho).length, 0)
    + filas.confeccion.filter(f => f.hecho).length + (corte?.hecho ? 1 : 0)
  const pct = total ? Math.round(hechos / total * 100) : 100

  const Estado = ({ hecho }) => hecho
    ? <span style={{ color: '#16a34a', fontSize: 13 }}>✓</span>
    : <span style={{ color: '#d97706', fontSize: 12 }}>⏳</span>

  const BotonOk = ({ onClick }) => (
    <button onClick={onClick} title="Marcar como revisado sin cambiar el precio"
      style={{ background: '#dcfce7', color: '#16a34a', border: 'none', borderRadius: 6, padding: '4px 8px',
        fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>✓ OK</button>
  )

  const Encabezado = ({ icono, titulo, lista }) => {
    const h = lista.filter(f => f.hecho).length
    return (
      <div style={{ padding: '10px 16px', background: 'var(--surface2)', borderBottom: '1px solid var(--border)',
        display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <span style={{ fontWeight: 700 }}>{icono} {titulo}</span>
        <span style={{ fontSize: 13, color: h === lista.length ? '#16a34a' : 'var(--text2)' }}>
          {h} de {lista.length} hecho{lista.length === 1 ? '' : 's'}
        </span>
      </div>
    )
  }

  return (
    <div className="page">
      <button onClick={onVolver} className="btn btn-outline btn-sm" style={{ marginBottom: 12 }}>← Volver a Artículos</button>

      <div className="page-header">
        <div>
          <div className="page-title">🧾 Recotizar {temporada.nombre}</div>
          <div className="page-sub">
            {total === 0 ? 'No falta recotizar nada' : `${hechos} de ${total} hechos · se tilda solo al cambiar el precio, o con ✓ OK si no cambió`}
          </div>
        </div>
      </div>

      {cerrada && (
        <div style={{ marginBottom: 14, padding: '10px 14px', background: 'var(--rojo-bg)', border: '1px solid #fca5a5',
          borderRadius: 10, fontSize: 13, color: 'var(--rojo)' }}>
          🔒 Esta temporada está cerrada: se puede mirar, pero no cambiar.
        </div>
      )}

      {total > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ height: 8, background: 'var(--surface2)', borderRadius: 8, overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: pct === 100 ? '#16a34a' : 'var(--azul)', transition: 'width .3s' }} />
          </div>
        </div>
      )}

      {total > 0 && (
        <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
          <input className="form-input" placeholder="🔍 Buscar tela, avío, percha o artículo..." value={busqueda}
            onChange={e => setBusqueda(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          <button className="btn btn-sm btn-outline" onClick={() => setOcultarHechos(v => !v)}>
            {ocultarHechos ? 'Mostrar también lo hecho' : 'Ocultar lo que ya hice'}
          </button>
        </div>
      )}

      {/* ── CORTE ── */}
      {corte && coincide('corte') && visible(corte) && (
        <div className="card" style={{ overflow: 'hidden', marginBottom: 16 }}>
          <Encabezado icono="📐" titulo="Corte" lista={[corte]} />
          <div className="precio-item" style={{ background: corte.hecho ? undefined : '#fffdf5' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Estado hecho={corte.hecho} /> Precio de corte
              </div>
              <div style={{ fontSize: 11, color: 'var(--text3)' }}>se aplica a todos los artículos</div>
            </div>
            {editando === 'corte' ? (
              <EditInline valor={corte.precio} onSave={v => guardarCorte(v)} onCancel={() => setEditando(null)} />
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <b style={{ fontSize: 15 }}>{fmt(corte.precio)}</b>
                {!corte.hecho && !cerrada && <BotonOk onClick={() => guardarCorte(null, true)} />}
                {!cerrada && <button className="btn-icon" onClick={() => setEditando('corte')}>✏️</button>}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TELAS, AVÍOS, PERCHAS ── */}
      {GRUPOS.map(g => {
        const lista = filas[g.clave]
        const mostrar = lista.filter(f => coincide(f.nombre) && visible(f))
        if (!lista.length || !mostrar.length) return null
        return (
          <div key={g.clave} className="card" style={{ overflow: 'hidden', marginBottom: 16 }}>
            <Encabezado icono={g.icono} titulo={g.titulo} lista={lista} />
            {mostrar.map(f => {
              const ant = Number(f.precio_anterior)
              const varia = ant > 0 && ant !== Number(f.precio) ? (Number(f.precio) - ant) / ant * 100 : null
              return (
                <div key={f.id} className="precio-item" style={{ background: f.hecho ? undefined : '#fffdf5' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Estado hecho={f.hecho} /> {f.nombre}
                    </div>
                    <div style={{ fontSize: 11, color: f.uso ? 'var(--text3)' : '#a16207', marginTop: 1 }}>
                      {f.uso ? `en ${f.uso} artículo${f.uso === 1 ? '' : 's'}` : 'no lo usa ningún artículo de esta temporada'}
                      {f.unidad ? ` · por ${f.unidad}` : ''}
                      {varia !== null && <>
                        {' · antes '}{fmt(ant)}{' '}
                        <b style={{ color: varia > 0 ? '#dc2626' : '#16a34a' }}>{varia > 0 ? '+' : ''}{varia.toFixed(0)}%</b>
                      </>}
                    </div>
                  </div>
                  {editando === `${g.clave}:${f.id}` ? (
                    <EditInline valor={f.precio} onSave={v => guardarInsumo(g, f, v)} onCancel={() => setEditando(null)} />
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <b style={{ fontSize: 15, color: f.hecho ? undefined : 'var(--text2)' }}>{fmt(f.precio)}</b>
                      {!f.hecho && !cerrada && <BotonOk onClick={() => okInsumo(g, f)} />}
                      {!cerrada && <button className="btn-icon" onClick={() => setEditando(`${g.clave}:${f.id}`)}>✏️</button>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}

      {/* ── CONFECCIÓN ── */}
      {(() => {
        const lista = filas.confeccion
        const mostrar = lista.filter(f => coincide(f.codigo, f.descripcion) && visible(f))
        if (!lista.length || !mostrar.length) return null
        return (
          <div className="card" style={{ overflow: 'hidden', marginBottom: 16 }}>
            <Encabezado icono="✂️" titulo="Confección" lista={lista} />
            {mostrar.map(f => (
              <div key={f.id} className="precio-item" style={{ background: f.hecho ? undefined : '#fffdf5' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Estado hecho={f.hecho} /> {f.codigo}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 1 }}>{f.descripcion || 'Sin descripción'}</div>
                </div>
                {editando === `confeccion:${f.id}` ? (
                  <EditInline valor={f.confeccion} onSave={v => guardarConfeccion(f, v)} onCancel={() => setEditando(null)} />
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <b style={{ fontSize: 15, color: f.hecho ? undefined : 'var(--text2)' }}>{fmt(f.confeccion)}</b>
                    {!f.hecho && !cerrada && <BotonOk onClick={() => okConfeccion(f)} />}
                    {!cerrada && <button className="btn-icon" onClick={() => setEditando(`confeccion:${f.id}`)}>✏️</button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      })()}

      {total > 0 && hechos === total && (
        <div style={{ padding: '14px 16px', background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: 10,
          color: '#166534', fontWeight: 700, fontSize: 14 }}>
          ✅ Listo: {temporada.nombre} tiene todo recotizado.
        </div>
      )}
      {total === 0 && (
        <div className="empty"><div className="empty-icon">✅</div><div className="empty-title">No falta recotizar nada en {temporada.nombre}</div></div>
      )}
    </div>
  )
}
