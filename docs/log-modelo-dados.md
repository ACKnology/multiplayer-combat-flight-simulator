# Log de pilotos/eventos — modelo de dados (warehouse leve)

Desenho dimensional enxuto sobre o Postgres que o simulador já usa.
Objetivo: dashboard consultável sem varrer evento cru, escrita em lote
assíncrona fora do caminho do frame, retenção curta e índices só onde a
consulta pede. Todas as tabelas são aditivas e o código tolera ausência
(preview não cai se o `drizzle-kit push` ainda não criou).

## Grão de cada tabela

| Tabela | Grão | Papel |
|---|---|---|
| `pilot_sessions` | 1 linha por sessão de voo (player_id efêmero) | fato de sessão: entrou/saiu, duração, IP, config do voo (JSONB), clima real/simulado (JSONB), velocidade máx/média amostrada a cada ~10 s |
| `sim_events` | 1 linha por evento (tiros agregados por rajada) | fato de evento bruto, retenção 30 dias |
| `fact_landing_attempt` | 1 linha por tentativa de pouso | fato analítico: outcome (touchdown/go_around/success/crash/splash), velocidade, razão de descida, autorizado? |
| `dim_pilot` | 1 linha por callsign | dimensão conformada do piloto: primeira/última vez, sessões, tempo total |
| `dim_aircraft` | 1 linha por aeronave do catálogo | dimensão: sessões, decolagens, pousos |
| `dim_airport` | 1 linha por ICAO | dimensão: sessões, decolagens, pousos, arremetidas |
| `agg_pilot_daily` | 1 linha por (dia UTC, callsign) | agregado incremental: sessões, duração, tiros, acertos, kills, mortes, crashes, explosões, decolagens, pousos, arremetidas, sem-autorização, rádio, velocidade máx |

## Chaves e escolhas

- Chaves naturais nas dimensões (callsign, id da aeronave, ICAO): são os
  identificadores que o jogo já mostra; surrogate key não pagaria o custo
  num volume de hobby. `player_id` é efêmero por sessão e fica só no fato
  de sessão/evento, nunca como dimensão.
- JSONB só onde o esquema é aberto (config do voo, clima, detalhe do
  evento); tudo que o dashboard agrega é coluna tipada. Sem EAV.
- Agregado mantido na escrita (upsert com incremento atômico), não por
  job: leitura do dashboard é `SELECT` direto no agregado/dimensões.
  Evento cru só alimenta a linha do tempo (últimos N, com filtro).
- Velocidade: amostra a cada ~10 s no heartbeat da sessão (máx + soma +
  contagem → média derivada), sem guardar série temporal.
- Tentativa de pouso detectada no cliente (aproximação <600 ft AGL
  descendo arma; toque/arremetida/sucesso) e gravada como fato próprio,
  separada do evento cru, porque é a pergunta analítica recorrente.

## Índices (só os das consultas)

- `pilot_sessions(connected_at)`, `(player_id, disconnected_at)` — lista
  recente e sessão aberta do piloto.
- `sim_events(created_at)`, `(kind, id)`, `(callsign, id)` — linha do
  tempo e filtros por tipo/piloto.
- `fact_landing_attempt(created_at)`, `(callsign, id)`.
- Dimensões e agregado: PK basta (ordenação por contador é seq scan em
  tabela minúscula).

## Retenção

- `sim_events`: 30 dias. `pilot_sessions` encerradas: 90 dias.
- Dimensões, fato de pouso e agregado diário: permanentes (crescem devagar:
  agregado = pilotos × dias).
- Poda oportunista no sync (probabilística, fora do caminho quente).

## Privacidade

IP só em `pilot_sessions` e no evento `connect`, exibido apenas na janela
`/pilotos`; nunca trafega para outros pilotos no jogo. Se
`PILOT_LOG_TOKEN` estiver configurado na Vercel, a API exige o token.
