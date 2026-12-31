# MCP do simulador de voo

Servidor MCP (Model Context Protocol) do simulador: quem conecta tem
**todas as informações** — telemetria completa da aeronave, guerra e
armamento (projéteis/mísseis em voo, hostis), clima, aeroportos e
aeronaves em aproximação, tráfego NPC/multiplayer/ADS-B, eventos/rádio —
e **controle completo**: pilotagem (manche, manete, trem, flaps, motor,
armas, contramedidas), piloto automático por alvos, e ATC (mensagens de
rádio, autorizações, comando do tráfego). Propósito: uma IA atuar como
**piloto automático e navegador** do voo — ou qualquer outro papel,
como um **controlador de tráfego aéreo** externo.

## As duas opções

### Opção 1 — RELAY NA NUVEM (padrão: sem programa local, sem Tailscale)

Por que não é "a própria página" sendo o servidor MCP? Porque o
navegador não escuta conexões de entrada — nenhum cliente MCP alcança
uma aba. Mas ele pode conectar **para fora**: navegador e cliente MCP
conectam no relay deste site (Vercel + Postgres já existentes) e
comandos/telemetria passam pela fila. Para o Chris: **nada para rodar
no PC**.

1. No **hangar**, ligue **MCP — CONTROLE EXTERNO**, deixe
   **RELAY NA NUVEM**, clique **GERAR** no token e passe o token a
   quem vai conectar (trate como senha). Entre no voo; a aba precisa
   ficar aberta.
2. Quem conecta aponta o cliente MCP remoto para
   `https://sbvs-teste.vercel.app/api/mcp` com
   `Authorization: Bearer <token>` — ou, se o cliente só fala stdio,
   roda este servidor em modo relay (em qualquer máquina, não no PC
   do Chris):

```json
{
  "mcpServers": {
    "simulador-voo": {
      "command": "node",
      "args": ["mcp/server.mjs"],
      "env": {
        "SIM_MCP_RELAY_URL": "https://sbvs-teste.vercel.app",
        "SIM_MCP_TOKEN": "token-gerado-no-hangar"
      }
    }
  }
}
```

Limites do relay: latência de ida e volta ~0,5–1,5 s (fila + polling
do navegador) — ótimo para piloto automático/ATC, manche direto fica
lento; sem a aba aberta/no voo, não há quem responda; o token é a
única credencial (só o SHA-256 dele é gravado no servidor).

### Opção 2 — PONTE LOCAL / TAILSCALE (manche mais rápido)

1. No computador do Chris, na pasta do projeto:
   `SIM_MCP_TOKEN=escolha-um-token npm run mcp`
   (sem token definido, o servidor gera um e mostra no terminal).
2. No **hangar** do simulador, ligue **MCP — CONTROLE EXTERNO**,
   escolha **PONTE LOCAL / TAILSCALE**, cole o mesmo token (ou gere um
   lá e use o mesmo na ponte) e confira o endereço da ponte
   (`http://127.0.0.1:8790` no próprio PC). O status mostra
   conectado/não conectado; a configuração fica salva. Entrar no voo
   liga a ponte. (Legado: abrir uma vez com `?mcp=TOKEN` também grava
   a mesma configuração.) Sem o repositório, rode a ponte pelo
   executável avulso **`sbvs-mcp-bridge.exe`** (pacote mínimo).
3. Configure o cliente MCP (a Joy, Muse, etc.) para rodar o servidor:

```json
{
  "mcpServers": {
    "simulador-voo": {
      "command": "node",
      "args": ["mcp/server.mjs"],
      "env": { "SIM_MCP_TOKEN": "escolha-um-token" }
    }
  }
}
```

4. A Joy então lê `get_telemetry`/`get_weather`/`get_traffic`, define
   proa/altitude/velocidade com `set_autopilot` (ou voa no manche com
   `set_stick`), cuida de trem/flaps e fala com o Chris pelo rádio com
   `atc_message`. Prompts prontos: `piloto_automatico` e
   `controlador_atc`. Resources: `sim://telemetry`, `sim://war`,
   `sim://weather`, `sim://traffic`, `sim://airports`, `sim://events`.

## Segurança

- Relay: token de 16+ caracteres obrigatório, só o SHA-256 dele vira
  "sala" no banco; fila/presença efêmeras (TTL de 2 min).
- Ponte local só em `127.0.0.1:8790` (nada exposto na rede) e só com o
  token; com o MCP desligado no hangar (ou sem token) o navegador nem
  tenta conectar. A página não inicia o servidor local sozinha.
- Quem tem o token tem controle total, inclusive armas: trate como senha.

## Joy alcançando o MCP via Tailscale (rede do Chris)

Cenário: o servidor MCP roda na máquina da Joy (VM), o simulador roda
no navegador do Chris. A ponte HTTP precisa ser alcançável pelo
navegador dele **só dentro da tailnet** — nunca na internet pública
(nada de `tailscale funnel`, nada de bind `0.0.0.0`; o servidor
recusa os dois). Token obrigatório fora do loopback.

### Opção A (recomendada): `tailscale serve` com HTTPS

HTTPS evita o bloqueio de conteúdo misto do navegador (página
`https://` chamando `http://100.x` costuma ser barrada).

1. Na máquina da Joy, entrar na tailnet do Chris:
   `tailscale up` (autorizar no painel; ideal: ACL liberando só a
   porta 8443 dessa máquina para os aparelhos do Chris).
2. Subir o MCP local com token forte (16+ caracteres):
   `SIM_MCP_TOKEN=<redacted>
3. Publicar **só na tailnet** via serve:
   `tailscale serve --bg --https=8443 http://127.0.0.1:8790`
   Isso expõe `https://<maquina>.<tailnet>.ts.net:8443` apenas para
   quem está na tailnet, com certificado válido.
4. Chris, no hangar, liga o MCP, cola o token e põe o endereço
   `https://<maquina>.<tailnet>.ts.net:8443`. Fica salvo no navegador
   dele. (Legado: `?mcp=TOKEN&mcpUrl=https://<maquina>.<tailnet>.ts.net:8443`.)
5. Conferir: `tailscale serve status` na máquina da Joy;
   para desligar: `tailscale serve --https=8443 off`.

### Opção B: bind direto no endereço da tailnet

1. Descobrir o IP tailnet da máquina da Joy: `tailscale ip -4`
   (algo como `100.x.y.z`).
2. Subir com bind nesse endereço e token obrigatório:
   `SIM_MCP_HOST=100.x.y.z SIM_MCP_TOKEN=<redacted>
   O servidor recusa qualquer host que não seja loopback ou faixa
   da tailnet (`100.64.0.0/10`), e recusa subir sem token forte.
3. Chris, no hangar, liga o MCP, cola o token e põe o endereço
   `http://100.x.y.z:8790`. (Legado: `?mcp=TOKEN&mcpUrl=http://100.x.y.z:8790`.)
   Atenção: alguns navegadores bloqueiam `http://` a partir de
   página `https://` fora do loopback; se não conectar, use a
   Opção A.

### Segurança

- Token = controle total (inclusive armas): tratar como senha,
  trocar se vazar, nunca commitar.
- A ponte só aceita `https://` ou `http://` em loopback/tailnet no
  `mcpUrl`; URL pública é ignorada pelo simulador.
- ACL do Tailscale: liberar só `tcp:8443` (ou `tcp:8790` na
  Opção B) da máquina da Joy para os aparelhos do Chris.
