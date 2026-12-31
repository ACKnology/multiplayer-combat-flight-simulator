# Banco de amostras do som híbrido (Frente 5)

Estado em 31/12/2026 (v2.17.0): **não há amostras aqui**. Nenhuma fonte
de gravações de turbina/hélice com licença livre verificável foi
confirmada nesta etapa, então nada foi baixado nem pago — o som é o
procedural melhorado (pool de emissores, Doppler, absorção por
umidade, impacto/crack). A arquitetura de carregamento está pronta:
basta colocar arquivos de licença livre (CC0/CC-BY, com a licença
registrada neste README) + um `manifest.json` nesta pasta, sem tocar
em código.

## Formato esperado

`manifest.json`:

```json
{
  "classes": {
    "jet":    { "idle": "jet/idle.ogg", "military": "jet/military.ogg", "ab": "jet/ab.ogg", "start": "jet/start.ogg", "cut": "jet/cut.ogg" },
    "bypass": { "idle": "bypass/idle.ogg", "military": "bypass/military.ogg" },
    "prop":   { "idle": "prop/idle.ogg", "military": "prop/military.ogg", "start": "prop/start.ogg", "cut": "prop/cut.ogg" }
  }
}
```

- Classes: `jet` (caça com pós-combustão), `bypass` (jato comercial /
  sem AB), `prop` (hélice). Classe ausente cai para `jet`, depois para
  a primeira disponível.
- Regimes em loop: `idle` (marcha lenta), `military` (potência
  militar/máxima seca), `ab` (pós-combustão). Loops de 4–10 s, sem
  clique nas pontas (crossfade aplicado na edição do arquivo).
- One-shots: `start` (partida) e `cut` (corte) — tocam na transição
  de regime da aeronave do jogador.
- O motor faz crossfade entre regimes pelo RPM, pitch pelo
  RPM × Doppler, e mantém a camada procedural por cima (vento,
  buffet, reverso, absorção atmosférica, diretividade). Nas Opções,
  "Som híbrido" desligado = procedural puro.
- Formatos: `.ogg` (Vorbis) ou `.mp3`, mono ou estéreo, 44,1/48 kHz.

## Licenças

Ao adicionar amostras, registre aqui: arquivo, fonte (URL), autor e
licença. Sem licença livre verificável, não entra.
