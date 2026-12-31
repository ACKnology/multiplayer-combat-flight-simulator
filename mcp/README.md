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

## Como conectar (ex.: a Joy pilotando a aeronave do Chris)

1. No computador do Chris, na pasta do projeto:
   `SIM_MCP_TOKEN=escolha-um-token npm run mcp`
   (sem token definido, o servidor gera um e mostra no terminal).
2. Abra o simulador uma vez com o token na URL e entre no voo:
   `https://sbvs-teste.vercel.app/?mcp=escolha-um-token`
   (o token fica salvo no navegador; nas próximas vezes não precisa).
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

- Ponte só em `127.0.0.1:8790` (nada exposto na rede) e só com o token;
  sem `?mcp=TOKEN` o navegador nem tenta conectar.
- Quem tem o token tem controle total, inclusive armas: trate como senha.
