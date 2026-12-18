# Arena de Círculos — servidor en línea

Un solo link para todos. Reemplaza a ARENA_DE_CIRCULOS_BY_BRISITA.exe (ya no hace falta
el túnel de Cloudflare ni que alguien deje su PC prendida).

## Publicarlo gratis en Render (un link fijo)
1. Subí esta carpeta a un repositorio de GitHub (sin `node_modules`).
2. En https://render.com → New → Web Service → elegí el repo.
   Detecta `render.yaml` solo (Node, plan Free). Deploy.
3. Render te da un link tipo `https://arena-de-circulos.onrender.com`. Ese es el link para todos.
   - Plan gratis: se duerme tras ~15 min sin nadie; la primera persona espera ~30-60 s y el
     juego muestra "Despertando el servidor…". Mientras haya gente, no se reinicia.

## Probarlo en tu PC
Instalá Node.js 18+ y ejecutá `INICIAR_LOCAL.bat` (o `npm install && npm start`) → http://localhost:8790

## Cómo funciona
- El juego sigue siendo "host + clientes": quien crea la sala corre la simulación y el servidor
  solo retransmite (y los jugadores se conectan P2P por WebRTC cuando se puede, ⚡P2P).
  Por eso el host conviene que tenga buena PC y buen internet.
- Salas: privadas con código, públicas, y "rápida" (se une a una pública al azar o crea una).
- Si el host se desconecta con la partida empezada, la sala espera 15 min a que vuelva.
