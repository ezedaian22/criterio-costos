import React, { useState } from 'react'
import { sb } from '../lib/nucleo.js'

// Traduce los errores de Supabase, que vienen en inglés y son crípticos.
function explicar(mensaje) {
  const m = (mensaje || '').toLowerCase()
  if (m.includes('invalid login credentials')) return 'El usuario o la contraseña no son correctos.'
  if (m.includes('email not confirmed')) return 'La cuenta todavía no está confirmada. Revisá el correo de confirmación.'
  if (m.includes('too many requests') || m.includes('rate limit')) return 'Demasiados intentos seguidos. Esperá un minuto y probá de nuevo.'
  if (m.includes('failed to fetch') || m.includes('network')) return 'No hay conexión con el servidor. Revisá internet.'
  return mensaje || 'No se pudo entrar.'
}

export function Login() {
  const [correo, setCorreo] = useState('')
  const [clave, setClave] = useState('')
  const [entrando, setEntrando] = useState(false)
  const [error, setError] = useState('')

  async function entrar(e) {
    e.preventDefault()
    if (!correo.trim() || !clave) return
    setEntrando(true)
    setError('')
    const { error } = await sb.auth.signInWithPassword({
      // Se escribe solo el usuario ("talleres"); Supabase pide un correo, así que
      // se completa con el dominio. Si alguien escribe el correo entero, va tal cual.
      email: correo.includes('@') ? correo.trim() : correo.trim().toLowerCase() + '@criterio.com',
      password: clave,
    })
    setEntrando(false)
    if (error) {
      setError(explicar(error.message))
      setClave('')
    }
    // Si sale bien no hay que hacer nada: onAuthStateChange muestra la app.
  }

  return (
    <div className="caratula">
      <div className="caratula-logo">Criterio <span>Costos</span></div>
      <div className="caratula-sub">Ingresá para continuar</div>

      <form onSubmit={entrar} className="login-caja">
        <div className="form-group">
          <label className="form-label" htmlFor="correo">Usuario</label>
          <input
            id="correo"
            className="form-input"
            type="text"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="username"
            value={correo}
            onChange={e => { setCorreo(e.target.value); setError('') }}
            autoFocus
          />
        </div>

        <div className="form-group">
          <label className="form-label" htmlFor="clave">Contraseña</label>
          <input
            id="clave"
            className="form-input"
            type="password"
            autoComplete="current-password"
            value={clave}
            onChange={e => { setClave(e.target.value); setError('') }}
          />
        </div>

        {error && <div className="login-error">{error}</div>}

        <button
          className="btn btn-primary"
          type="submit"
          style={{ width: '100%', minHeight: 46, marginTop: 4 }}
          disabled={entrando || !correo.trim() || !clave}
        >
          {entrando ? 'Entrando...' : 'Entrar'}
        </button>
      </form>
    </div>
  )
}
