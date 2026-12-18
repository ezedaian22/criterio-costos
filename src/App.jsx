import React, { useState, useEffect, useRef, useCallback } from 'react'
import { sb, getTemporadas, getConfig, porCodigo, detectarEstacion } from './lib/nucleo.js'
import { BuscadorFijo, ModalNuevaTemp } from './componentes.jsx'
import { Dialogos } from './lib/dialogos.jsx'
import { ArticulosPage } from './paginas/Articulos.jsx'
import { ListaPreciosPage } from './paginas/ListaPrecios.jsx'
import { PreciosPage } from './paginas/Precios.jsx'
import { ConfeccionPage } from './paginas/Confeccion.jsx'
import { RecotizarPage } from './paginas/Recotizar.jsx'
import { ComparadorPage } from './paginas/Comparador.jsx'
import { ConfigPage } from './paginas/Config.jsx'
import { Login } from './paginas/Login.jsx'

// Leyenda fija arriba de todo con la fecha del último backup local (ver
// Documents/criterio-costos-respaldo). El script de backup inserta una fila
// en costos.backups_log cada vez que corre; acá solo se lee la última.
// Si la tabla todavía no existe, no se muestra nada: no es un error del
// usuario, es que falta correr supabase/04-registro-de-backups.sql.
function UltimoBackup(){
  const[ultimo,setUltimo]=useState(null)

  useEffect(()=>{
    sb.schema('costos').from('backups_log')
      .select('created_at, ok')
      .order('created_at',{ascending:false})
      .limit(1)
      .then(({data,error})=>{ if(!error&&data&&data[0])setUltimo(data[0]) })
  },[])

  if(!ultimo)return null

  const fecha=new Date(ultimo.created_at)
  const fechaTexto=fecha.toLocaleDateString('es-AR')+' '+fecha.toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'})
  // Este backup corre TODOS los días a las 13:50 (el de talleres, solo hábiles).
  // Más de 2 días sin uno nuevo ya no se explica por un fin de semana: es que
  // la máquina estuvo apagada mucho tiempo o la tarea dejó de correr.
  const diasSinCorrer=(Date.now()-fecha.getTime())/86400000
  const estado=!ultimo.ok?'error':diasSinCorrer>2?'atrasado':'ok'

  const estilos={
    ok:       {bg:'var(--verde-bg)',   color:'var(--verde)',    texto:`🗄️ Último backup: ${fechaTexto}`},
    atrasado: {bg:'var(--amarillo-bg)',color:'var(--amarillo)', texto:`⚠️ Último backup: ${fechaTexto} (hace más de 2 días)`},
    error:    {bg:'var(--rojo-bg)',    color:'var(--rojo)',     texto:`❌ El último backup (${fechaTexto}) falló — revisar backup.log`},
  }[estado]

  return(
    <div style={{background:estilos.bg,color:estilos.color,fontSize:12,fontWeight:600,textAlign:'center',padding:'4px 8px'}}>
      {estilos.texto}
    </div>
  )
}

export default function App(){
  // Sesión: undefined = todavía averiguando, null = sin entrar, objeto = adentro.
  const[sesion,setSesion]=useState(undefined)

  useEffect(()=>{
    sb.auth.getSession().then(({data})=>setSesion(data.session??null))
    const{data:sub}=sb.auth.onAuthStateChange((_evento,s)=>setSesion(s??null))
    return()=>sub.subscription.unsubscribe()
  },[])

  if(sesion===undefined)return <div className="loading">⏳ Cargando...</div>
  if(sesion===null)return <Login/>

  // El cartel del backup va acá adentro, después del login: a quien todavía no
  // entró no se le muestra nada del estado interno del sistema.
  return(
    <>
      <UltimoBackup/>
      <Dialogos/>
      <AppInterna alSalir={()=>sb.auth.signOut()}/>
    </>
  )
}

function AppInterna({alSalir}){
  const[pantalla,setPantalla]=useState('caratula')
  const[estacion,setEstacion]=useState(null)
  const[tab,setTab]=useState('articulos')
  const[temporadas,setTemporadas]=useState([])
  const[temporada,setTemporada]=useState(null)
  const[config,setConfig]=useState(null)
  const[loading,setLoading]=useState(true)
  const[mTemp,setMTemp]=useState(false)
  const[mCambiar,setMCambiar]=useState(false)
  // Buscador global: índice liviano de la temporada para saltar a un artículo
  // desde cualquier pantalla, incluso estando dentro de otro artículo.
  const[indice,setIndice]=useState([])
  const[pedido,setPedido]=useState(null)

  useEffect(()=>{
    getTemporadas().then(ts=>{setTemporadas(ts);setLoading(false)})
  },[])

  // El índice del buscador sale de la vista precio_articulo, que ya trae el costo
  // y los cinco precios resueltos en una sola consulta. Se traen TODAS las
  // temporadas, no solo la abierta: buscar un código de invierno estando en
  // verano tiene que encontrarlo igual. Si la vista no estuviera creada, se cae
  // a la consulta simple y el buscador anda igual, solo que sin los precios.
  const montado=useRef(true)
  const ultimaCarga=useRef(0)
  useEffect(()=>()=>{montado.current=false},[])

  const cargarIndice=useCallback(async()=>{
    ultimaCarga.current=Date.now()
    // Supabase devuelve de a 1000 filas: se pide por páginas para no perder
    // artículos (ni telas) cuando se pase de ese número.
    const todo=async armar=>{
      let filas=[]
      for(let desde=0;;desde+=1000){
        const{data,error}=await armar().range(desde,desde+999)
        if(error)return{data:null,error}
        filas=filas.concat(data||[])
        if(!data||data.length<1000)return{data:filas,error:null}
      }
    }
    const[{data,error},{data:telas}]=await Promise.all([
      todo(()=>sb.schema('costos').from('precio_articulo')
        .select('articulo_id,temporada_id,temporada,codigo,descripcion,costo,precio_venta,es_a_mano,precio_criterio,es_criterio_a_mano,precio_greguera,precio_balbi,precio_sucati')),
      // Telas de cada artículo, para poder buscar también por nombre de tela
      todo(()=>sb.schema('costos').from('articulo_telas').select('articulo_id,precios_tela(nombre)')),
    ])
    if(!montado.current)return
    const telasDe={}
    for(const t of telas||[]){
      const n=t.precios_tela?.nombre
      if(!n)continue
      const l=telasDe[t.articulo_id]||(telasDe[t.articulo_id]=[])
      if(!l.includes(n))l.push(n)
    }
    if(!error&&data?.length){
      setIndice(data.map(x=>({...x,id:x.articulo_id,telas:telasDe[x.articulo_id]||[]})).sort(porCodigo))
      return
    }
    const{data:d2}=await sb.schema('costos').from('articulos').select('id,temporada_id,codigo,descripcion')
    if(montado.current)setIndice((d2||[]).map(x=>({...x,telas:telasDe[x.id]||[]})).sort(porCodigo))
  },[])

  useEffect(()=>{cargarIndice()},[cargarIndice])

  // Antes esto se pedía UNA sola vez, al abrir la app: un precio que se tocaba
  // después, o un artículo recién creado, no se veían nunca en el buscador
  // hasta recargar la página entera. Ahora se vuelve a pedir cada vez que el
  // buscador se usa. El segundo de guarda es solo para que un mismo clic no
  // dispare la consulta dos veces.
  const refrescarIndice=useCallback(()=>{
    if(Date.now()-ultimaCarga.current>1000)cargarIndice()
  },[cargarIndice])

  async function elegirTemporada(t){
    // La configuración se trae ANTES de cambiar la temporada, y las dos se
    // cambian juntas. Antes se cambiaba la temporada primero y la config
    // llegaba después: por un instante la pantalla tenía la temporada nueva
    // con los márgenes y el corte de la vieja.
    const c=await getConfig(t.id)
    setTemporada(t)
    setConfig(c)
    // El selector de arriba muestra temporadas de las dos estaciones: al pasar
    // de Verano a un Invierno, la estación también cambia. "+ Nueva temporada"
    // la usa para sugerir el nombre y para saber de cuáles se puede clonar.
    setEstacion(detectarEstacion(t.nombre))
    setPantalla('app')
    setMCambiar(false)
    setMTemp(false)
  }

  // Relee las temporadas y refresca la que está abierta, para que el
  // "último código" (que ahora vive en la base) se vea al instante.
  async function refrescarTemporadas(){
    const ts=await getTemporadas()
    setTemporadas(ts)
    if(temporada){
      const actual=ts.find(x=>x.id===temporada.id)
      if(actual)setTemporada(actual)
    }
  }

  async function crearTemporada(nombre,yaCreada){
    if(!yaCreada) await sb.schema('costos').from('temporadas').insert({nombre,activa:false})
    const ts=await getTemporadas()
    setTemporadas(ts)
    const nueva=ts.find(t=>t.nombre===nombre)
    if(nueva)elegirTemporada(nueva)
  }

  async function elegirEstacion(est){
    setEstacion(est)
    const lista=temporadas.filter(t=>detectarEstacion(t.nombre)===est)
    if(lista.length===1){
      elegirTemporada(lista[0])
    } else if(lista.length===0){
      setMTemp(true)
    } else {
      // multiple → show picker inline on carátula
      setPantalla('picker')
    }
  }

  if(loading)return React.createElement('div',{className:'loading'},'⏳ Cargando...')

  if(pantalla==='caratula'){
    return(
      <div className="caratula">
        <div className="caratula-logo">Criterio <span>Costos</span></div>
        <div className="caratula-sub">Elegí la temporada</div>
        <div className="caratula-estaciones">
          <button className="estacion-card" onClick={()=>elegirEstacion('invierno')}>
            <span>❄️</span><div>Invierno</div>
          </button>
          <button className="estacion-card" onClick={()=>elegirEstacion('verano')}>
            <span>☀️</span><div>Verano</div>
          </button>
        </div>
        {mTemp&&<ModalNuevaTemp sugerido={estacion==='invierno'?'Invierno ':'Verano '} temporadas={temporadas} estacion={estacion} onClose={()=>setMTemp(false)} onSave={crearTemporada}/>}
      </div>
    )
  }

  if(pantalla==='picker'){
    const lista=temporadas.filter(t=>detectarEstacion(t.nombre)===estacion)
    return(
      <div className="caratula">
        <button onClick={()=>setPantalla('caratula')} style={{position:'absolute',top:18,left:18,display:'flex',alignItems:'center',gap:6,color:'var(--text2)',background:'none',border:'none',cursor:'pointer',fontSize:14}}>← Volver</button>
        <div className="caratula-logo" style={{fontSize:26,marginBottom:4}}>{estacion==='invierno'?'❄️ Invierno':'☀️ Verano'}</div>
        <div className="caratula-sub">Elegí una temporada o creá una nueva</div>
        <div style={{display:'flex',flexDirection:'column',gap:10,width:'100%',maxWidth:360}}>
          {lista.map(t=>(
            <button key={t.id} className="btn btn-outline" style={{minHeight:48,fontSize:15}} onClick={()=>elegirTemporada(t)}>{t.nombre}</button>
          ))}
          <button className="btn btn-primary" style={{minHeight:48}} onClick={()=>setMTemp(true)}>+ Nueva temporada</button>
        </div>
        {mTemp&&<ModalNuevaTemp sugerido={estacion==='invierno'?'Invierno ':'Verano '} temporadas={temporadas} estacion={estacion} onClose={()=>setMTemp(false)} onSave={crearTemporada}/>}
      </div>
    )
  }

  const tabs=['articulos','lista','telas','avios','perchas','confeccion','comparar','config']
  const tabLabel={articulos:'📦 Artículos',lista:'🏷️ Lista',telas:'🧵 Telas',avios:'🪡 Avíos',perchas:'🧲 Perchas',confeccion:'✂️ Confección',comparar:'📊 Comparar',config:'⚙️ Config'}

  return(
    <div>
      <nav className="nav">
        <div className="nav-brand" style={{cursor:'pointer'}} onClick={()=>setPantalla('caratula')}>Criterio <span>Costos</span></div>
        {tabs.map(t=>(
          <div key={t} className={`nav-tab ${tab===t?'active':''}`} onClick={()=>setTab(t)}>{tabLabel[t]}</div>
        ))}
        <div className="nav-sel" style={{position:'relative'}}>
          <span className="tag tag-azul" style={{cursor:'pointer'}} onClick={()=>setMCambiar(v=>!v)}>{temporada?.nombre} ▾</span>
          {mCambiar&&(
            <div style={{position:'absolute',right:0,top:'calc(100% + 8px)',background:'var(--surface)',border:'1px solid var(--border)',borderRadius:10,boxShadow:'0 4px 20px rgba(0,0,0,0.12)',minWidth:230,zIndex:200,padding:8}}>
              <div style={{fontSize:11,fontWeight:700,color:'var(--text3)',textTransform:'uppercase',padding:'4px 10px 8px'}}>
                Temporadas
              </div>
              {/* Todas, de las dos estaciones, la última creada arriba: se va
                  armando sola como una línea de tiempo (Invierno 2027, Verano
                  2026, Invierno 2026...). Antes mostraba solo las de la estación
                  en la que se estaba parado. */}
              {[...temporadas].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))).map(t=>(
                <div key={t.id} onClick={()=>elegirTemporada(t)}
                  style={{padding:'9px 12px',borderRadius:7,cursor:'pointer',fontWeight:t.id===temporada?.id?700:400,background:t.id===temporada?.id?'var(--azul-bg)':'transparent',color:t.id===temporada?.id?'var(--azul)':'var(--text1)',fontSize:14,display:'flex',alignItems:'center',gap:8}}>
                  <span style={{fontSize:13}}>{detectarEstacion(t.nombre)==='invierno'?'❄️':detectarEstacion(t.nombre)==='verano'?'☀️':'📅'}</span>
                  <span style={{flex:1}}>{t.nombre}</span>
                  {t.cerrada&&<span title="Cerrada" style={{fontSize:12}}>🔒</span>}
                </div>
              ))}
              <div style={{borderTop:'1px solid var(--border)',marginTop:6,paddingTop:6}}>
                <div onClick={()=>{setMCambiar(false);setMTemp(true)}} style={{padding:'9px 12px',borderRadius:7,cursor:'pointer',color:'var(--azul)',fontWeight:600,fontSize:14}}>+ Nueva temporada</div>
                <div onClick={()=>{setMCambiar(false);setPantalla('caratula')}} style={{padding:'9px 12px',borderRadius:7,cursor:'pointer',color:'var(--text2)',fontSize:14}}>↩ Cambiar estación</div>
                <div onClick={()=>{setMCambiar(false);alSalir()}} style={{padding:'9px 12px',borderRadius:7,cursor:'pointer',color:'var(--rojo)',fontSize:14}}>🚪 Cerrar sesión</div>
              </div>
            </div>
          )}
          {mTemp&&<ModalNuevaTemp sugerido={estacion==='invierno'?'Invierno ':'Verano '} temporadas={temporadas} estacion={estacion} onClose={()=>setMTemp(false)} onSave={crearTemporada}/>}
        </div>
      </nav>
      {temporada&&<BuscadorFijo indice={indice} temporadaId={temporada.id} onUsar={refrescarIndice} onElegir={a=>{setTab('articulos');setPedido(a)}}/>}
      {/* key: al cambiar de temporada la pantalla se arma de nuevo. Config, por
          ejemplo, copia los valores a su formulario al abrirse; sin esto se
          quedaba con los de la temporada anterior —el corte, los márgenes, el
          último código y si estaba cerrada— y "Guardar" los escribía en la nueva. */}
      {!temporada?<div className="empty"><div className="empty-title">Sin temporadas</div></div>
        :<React.Fragment key={temporada.id}>{
        tab==='articulos'?<ArticulosPage temporada={temporada} config={config} todasTemporadas={temporadas} pedido={pedido} onPedidoListo={()=>setPedido(null)} onTemporadaCambio={refrescarTemporadas} onRecotizar={()=>setTab('recotizar')}/>
        :tab==='lista'?<ListaPreciosPage temporada={temporada} config={config}/>
        :tab==='telas'?<PreciosPage tipo="precios_tela" titulo="Precios de Telas" icono="🧵" temporada={temporada}/>
        :tab==='avios'?<PreciosPage tipo="precios_avios" titulo="Precios de Avíos" icono="🪡" temporada={temporada}/>
        :tab==='perchas'?<PreciosPage tipo="precios_perchas" titulo="Precios de Perchas" icono="🧲" temporada={temporada}/>
        :tab==='confeccion'?<ConfeccionPage temporada={temporada}/>
        :tab==='recotizar'?<RecotizarPage temporada={temporada} onConfig={setConfig} onVolver={()=>setTab('articulos')}/>
        :tab==='comparar'?<ComparadorPage temporada={temporada} config={config} todasTemporadas={temporadas}/>
        :<ConfigPage temporada={temporada} config={config} onSave={setConfig} temporadas={temporadas} onTemporadas={ts=>{setTemporadas(ts)}} onTemporadaCambio={refrescarTemporadas}/>
      }</React.Fragment>}
    </div>
  )
}
