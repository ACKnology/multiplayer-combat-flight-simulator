# Log de atualizações — SBVS Flight Ops

Histórico de versões do simulador, do início do projeto até hoje. O mesmo
conteúdo aparece no hangar (botão LOG DE ATUALIZAÇÕES), a partir de
`src/lib/changelog.ts`.

**Como manter:** a cada nova versão, adicione uma entrada nova no topo
deste arquivo e de `CHANGELOG_ENTRIES` em `src/lib/changelog.ts`, no mesmo
commit que sobe o `APP_VERSION` em `src/lib/buildInfo.ts`. Não reescreva
entradas antigas — única exceção (pedido do Chris, 02/01/2027):
enriquecer entrada recente de correção com a causa raiz já conhecida,
sem inventar. **Bug corrigido lista a CAUSA RAIZ de onde estava o bug**
(arquivo/mecanismo e por que o sintoma aparecia daquele jeito), não só
o sintoma nem só a correção; causa desconhecida se declara como tal.

Origem até a v2.70.0: reconstruído em 02/01/2027 dos commits reais da
branch `teste` (196 commits desde 26/11/2026). Antes de 28/12/2026 não
havia numeração de versão (a semântica começou na v2.1.0). Não há
registro de v2.14.0 nos commits (salto de 2.13.1 para 2.15.0), nem de
v2.0.0/v1.x.

## v2.78.0 — 2027-01-02

Escala dinâmica de resolução (padrão ligada, piso de qualidade, UI nítida) + etiquetas 3D desligadas por padrão (navios/aviões/ambos)

Escala dinâmica de resolução como opção persistente nas Opções, ATIVADA por padrão (Chris, 02/01/2027): controlador por tempo de quadro com histerese (EMA, avaliação a cada ~0,5 s, cooldown após troca p/ o engasgo da realocação não contar como lentidão, aquecimento inicial ignorado) desce a resolução em degraus (100/90/80/70/60/50%) quando o quadro estoura o orçamento de 60 fps e sobe um degrau só com folga sustentada (~2 s), sem oscilar. TETO = pixelRatio do preset de qualidade escolhido (high 2, medium 1,5, low 1, limitado pelo devicePixelRatio): nunca passa do preset. PISO de qualidade = 50% do teto, nunca abaixo de 0,5 de pixelRatio absoluto (high desce até 1,0; medium até 0,75; low até 0,5). Só o canvas 3D escala (renderer + composer + tamanho dos pontos de estrelas/satélites/meteoros acompanhando); HUD, painéis, janelas e textos DOM ficam na resolução nativa, sempre nítidos, e as etiquetas 3D mantêm o tamanho de tela. Indicador discreto nas Opções com a escala atual (% do teto, pixelRatio e fps, via snapshot); desligar volta na hora à resolução fixa do preset. Etiquetas/tags no cenário 3D DESABILITADAS por padrão, com opção persistente nas Opções: desligadas / navios / aviões / ambos (segmentado nas Opções; tecla T e botão TAGS ciclam desligadas → ambos → aviões → navios, persistindo a escolha). Vale só p/ as etiquetas do cenário 3D (NPC, ADS-B, multiplayer, própria aeronave nas vistas externas e navios AIS/sintéticos, cada categoria pelo modo); mapa e radar continuam como estão, com os toggles próprios. Quem já tinha etiqueta ligada: antes o estado das tags 3D não era persistido (nascia ligado a cada sessão), então ninguém tem escolha salva p/ preservar — o padrão novo desligado vale p/ todo mundo até escolher nas Opções ou apertar T. Testes dynamicResolution+labelMode 8/8 e labels 4/4; typecheck completo limpo (só bun:test pré-existente).

## v2.77.2 — 2027-01-02

Changelog passa a listar bug corrigido com a causa raiz de onde estava o bug

Pedido do Chris: nas entradas do log de atualizações, bug corrigido lista a CAUSA RAIZ de onde estava o bug (arquivo/mecanismo e por que o sintoma aparecia daquele jeito), não só o sintoma nem só a correção; causa desconhecida se declara como tal. Regra registrada no cabeçalho de src/lib/changelog.ts e do CHANGELOG.md, valendo para as entradas daqui para frente. Nesta etapa: a entrada v2.77.1 foi enriquecida com a causa raiz da câmera deslocada (overlay assimétrico embaixo à esquerda — janela RELÓGIO & CLIMA — capturando o clique que só nascia no canvas; centro e embaixo à direita funcionavam porque lá o clique atravessava), e as entradas recentes de correção (v2.73.0 a v2.76.1) ganharam o rótulo BUG/CAUSA RAIZ onde a causa já era conhecida e já estava no texto — nada inventado, histórico não reescrito além desse enriquecimento.

## v2.77.1 — 2027-01-02

Arrasto da câmera do objeto observado em qualquer lugar da tela de voo

BUG: arrastar a câmera do objeto observado só funcionava no centro e embaixo à direita; embaixo à esquerda não pegava — parecia área de clique deslocada para a direita. CAUSA RAIZ: não era deslocamento de coordenadas (o canvas 3D é tela cheia, sem offset); era overlay assimétrico capturando o clique. O arrasto de órbita só nascia no pointerdown do canvas WebGL, e embaixo à esquerda fica a janela RELÓGIO & CLIMA (250 px, posição padrão x=12, y=altura−300 em ClockWeather.tsx), com radar e status também à esquerda — o clique caía nessas janelas e nunca chegava ao canvas. No centro (HUD pointer-events-none) e embaixo à direita (sem janela) o clique atravessava até o canvas, e por isso lá funcionava. CORREÇÃO: como o botão direito, o pointerdown virou global na tela de voo (decisão pura em cameraDrag.ts, teste 6/6): arrastar sobre fundo de painel/gaveta/menu/janela, incluindo embaixo à esquerda sobre a janela do relógio, orbita a câmera do objeto seguido (chase/orbit também; destroços esquerdo orbita e meio/Shift faz pan sobre overlays). Exceções que preservam tudo: elemento interativo (botão, link, campo, slider, radio, alça de arrastar janela/controle de tela, diálogo) fica com o clique; canvas do mapa/radar mantém pan/seleção próprios e o canvas 3D mantém o gesto dele sem duplicar; área rolável com toque continua rolando a lista; SLEW e mouse-controle sem arrasto de câmera. Typecheck completo limpo (só bun:test pré-existente).

## v2.77.0 — 2027-01-02

Opção NPCs: ligar/desligar o tráfego IA do circuito (padrão ligado, persistente nas Opções)

Desligado, os NPCs do circuito somem de verdade — modelo e etiqueta ocultos, física e rádio parados (fila de rádio do circuito descartada), fora de som, radar, mapa, colisão, armas/lock, esteira/contrail e do spawn — e param de custar performance; religar retoma cada um de onde parou, com o dano que tinha, sem teleporte nem respawn forçado (morto continua morto até o respawn dele). Não afeta tráfego real ADS-B, multiplayer, navios nem NPC criado via MCP: esse continua ativo mesmo com a opção desligada, e o MCP responde com clareza — spawn_npc avisa que o circuito está desligado mas o NPC MCP voa, command_npc/traffic_command num NPC do circuito desligado retornam erro explicando, get_traffic marca active por NPC e npcsOn nos limites. Guerra declarada não quebra: lock some, míssil em voo perde o alvo, seguir um NPC do circuito é encerrado ao desligar. Typecheck completo limpo (só bun:test pré-existente).

## v2.76.1 — 2027-01-02

Performance: gargalos do loop corrigidos + lingueta do HUD clicável de verdade

BUGS DE PERFORMANCE (causa raiz de cada um entre parênteses). Auditoria de performance do simulador todo (render, ADS-B, mapa, tiles, modelos, UI, som, física, alocações por quadro, snapshot). Corrigidos os de maior ganho/menor risco, sem mudar comportamento nem visual: (1) loadAudioLab fazia localStorage+JSON.parse+normalize (structuredClone) por aeronave por quadro no som externo — agora cache com invalidação ao salvar/outra aba; (2) coleta do som externo montava a lista a 60x/s p/ um pool que consome a ~11 Hz — agora na mesma cadência (toque/reverso detectados ≤90 ms depois); (3) contacts() do ADS-B era reconstruído 3x no mesmo quadro (esteira/contrail, boom, som) — cache de quadro de 6 ms; (4) landingChoice fazia flatMap+spread das pistas 2x por aeronave no ar por quadro — lista achatada uma vez + saída rápida em cruzeiro; (5) passe de heat haze rodava em tela cheia mesmo sem cone (cockpit olhando p/ frente) — desligado sem cone; (6) snapshot recalculava failureFactors/skyState/horizonState/shadowRainState várias vezes — uma vez cada; (7) nuvens: contagem de células sem filter repetido, sort de puffs sem slice, fieldCells com cache de 200 ms; cortinas de chuva ordenam por distância² pré-calculada (sem hypot no comparador); (8) loop de remotos sem alocação por quadro (scratch). BUG lingueta do HUD: não fazia nada ao clicar. CAUSA RAIZ: trilho de armas dos controles de tela e gavetas da direita (z-30) cobriam a lingueta (z-20) na mesma borda — agora z-40 (acima deles, abaixo dos modais), alterna no pointerup com tolerância a tremida como as gavetas, continua visível com o HUD desligado p/ religar; tecla 0 sem repeat. Typecheck completo limpo (só bun:test pré-existente), testes vizinhos 17/17.

## v2.76.0 — 2027-01-02

ADS-B em paralelo (Web Worker) + velocidade da voz do rádio funcionando em todos os caminhos

Carregamento paralelo do ADS-B: fetch, parse do JSON (~900 aeronaves) e ordenação por distância rodam numa Web Worker inline (Blob, sem build novo), fora da thread da janela — a lista próxima e a manipulação das janelas não esperam o conjunto de 500 km baixar/parsear/ordenar; a thread principal só ingere (modelo perto, contato só-dado longe). Worker indisponível (navegador/CSP) ou travada cai p/ o fetch na thread principal, comportamento de antes; resposta de rede de verdade (erro HTTP) não duplica a ida à fonte. Contatos distantes do mapa com cache de 500 ms (mapa a 10×/s + mcpState reusam o mesmo array, sem ~1.500 objetos novos por chamada). Captação, lista próxima, mapa de 500 km, clique em voo distante e pouso assumido intactos. BUG velocidade da voz. CAUSA RAIZ: o slider VELOCIDADE DA VOZ só era lido pelo TTS nativo de fallback — a voz fluida dos pilotos ADS-B usava cadência fixa e o processador de rádio tinha 1,15 fixo no código, então regular não mudava nada no caminho principal. Agora o valor do slider (0,8–1,35×, tom sempre preservado, urgência +8% sem pitch shift) vale nos três caminhos: fluida, processador e nativo; o botão Testar fala pelo caminho principal e serve de prévia. Valor salvo antigo fora da faixa (2,0) volta à cadência normal. Testes adsbWorker 2/2 e clampVoiceRate novos.

## v2.75.1 — 2027-01-02

Lista ADS-B separada dos 500 km do mapa: coleção próxima própria, painel sem processar o alcance inteiro

BUG painel ADS-B lento. CAUSA RAIZ: o painel continuava lento porque, mesmo filtrando p/ ~56 km, o info() convertia e ordenava TODOS os contatos dos 500 km (até ~1.500 só-dado + modelos) a cada 500 ms p/ mostrar dezenas — medido ~0,77 ms e ~1.500 objetos alocados por chamada em CPU de desktop, pior no celular. Agora a lista tem coleção própria (índice adsbListIndex) mantida na ingestão, na cadência do poll: dentro do raio configurável da lista entra, fora sai; acompanhado/marcado entra sempre e é resolvido por busca direta. O info() resolve só os membros do índice — os 500 km do mapa não são convertidos, ordenados nem filtrados no caminho da lista. Sem consulta extra à fonte (segunda ida ao adsb.fi/adsb.lol gastaria o rate limit do IP compartilhado da Vercel): a separação é de coleção/caminho de dados. Mudar o raio nas Opções reconstrói o índice uma única vez, fora do snapshot. Mapa de 500 km, captação e clique em voo distante (getFlight) intactos. Bônus: contato próximo sem modelo pelo teto de 36, e o despejado por um mais perto, viram contato só-dado em vez de sumir da lista/mapa. Testes adsbListIndex 4/4.

## v2.75.0 — 2027-01-02

Opções de tela: ligar/desligar dashboard compacto e listagem de armamentos

Duas opções persistentes novas nas Opções, padrão ligado como hoje: dashboard compacto (faixa IAS, Mach, altitude, QNH, velocidade vertical, proa, motor, G, trem, flap etc. com o painel oculto) e listagem de armamentos embaixo (canhão, bomba, míssil IR/radar, flare/chaff, pontos). Desligar some só a faixa respectiva — avisos críticos, seleção/disparo de armas e o resto da tela continuam iguais.

## v2.74.1 — 2027-01-02

Handle da janela ADS-B (acompanhando) preso na lateral: gesto da linguetinha corrigido

BUG handle da janela ADS-B preso. CAUSA RAIZ: qualquer movimento maior que 4px entre apertar e soltar a linguetinha contava como arrasto e suprimia o clique que abre/fecha — clique de verdade quase sempre anda mais que isso, então a gaveta não abria; e puxar a lingueta para dentro (gesto natural de abrir gaveta) não fazia nada, porque o arrasto só aceitava vertical. Correção no gesto de todas as gavetas (decisão pura tabGesture): clique com tremida de até 10px alterna abrir/fechar decidido no soltar (sem depender do evento de clique, que pode ser suprimido após captura), puxar para dentro abre, empurrar para fora fecha, arrasto vertical move na lateral; botão direito não inicia o gesto (é mouse-controle) e captura perdida limpa o estado. Teto de altura da lingueta alinhado ao clamp da janela (64px) para não brigarem durante o arrasto. Janela ACOMPANHANDO acima das outras gavetas (z-35) para a linguetinha nunca ficar sob outra janela da mesma lateral; reset de janelas também limpa o estado aberto/fechado dela. Linguetinha fixa na mesma posição aberta/fechada preservada. Testes drawer com gesto novo. Janela ADS-B fluida com o alcance de 500 km sem reduzir alcance: captação e mapa seguem mostrando tudo até 500 km, mas a lista da janela vira "tráfego real próximo" só com o raio antigo de 30 NM (~56 km, acompanhado/marcado nunca sai), com o raio da lista × o do mapa dito no cabeçalho e opção nas Opções para ajustar esse raio da lista (persistente, padrão 56 km, sem tocar na captação/mapa de 500 km), e virtualização (só linhas visíveis no DOM), busca com debounce de 150 ms, linhas memoizadas pelo que aparece na tela e painel memoizado; no motor, info() com throttle de 500 ms devolvendo o mesmo objeto entre snapshots (snapshot é 12×/s), sem ordenar/converter centenas de contatos a cada quadro. Clique em voo distante seleciona e busca rota (getFlight alcança o contato distante).

## v2.74.0 — 2027-01-02

ADS-B: simulador assume pouso/táxi ouvindo arremetida + colisão no solo sem inanição + contrail só em altitude

Desenho do Chris: na aproximação final alinhada/baixa/perto do toque o simulador ASSUME o comportamento (pouso no eixo, toque, desaceleração, saída, táxi até estacionar) e para de seguir o ADS-B cru, mas continua ouvindo o feed: arremetida/decolagem/abandono de verdade devolvem o controle ao dado real sem salto (posição/velocidade/rumo renderizados ficam, só alvo/metas mudam e a correção converge suave); feed sumido completa pouso/táxi e estaciona plausível. Táxi do feed (quem não pousou aqui) suavizado: salto de posição implausível truncado ao que andaria entre fixes (sem teleporte/vai-e-volta), rumo ignorado em baixa velocidade, teto físico de giro no solo, aceleração plausível entre fixes, correção contida; corrida de decolagem alinhada com rumo preso ao eixo da pista (decolagem assumida parcial: velocidade/subida seguem o feed). BUG colisão no solo (AZU4007 passou por cima sem colidir). CAUSA RAIZ provável: teto de pares da fase fina consumido na ordem do registro — pátio movimentado comia o teto todo quadro e quem passava por cima nunca era testado; candidatos agora ordenados por distância e teto 12, geometria no solo testada (jato taxiando encosta no caça parado). BUG contrail no chão. CAUSA RAIZ: emissão não exigia altitude real; agora exige altitude real (>1200 m AGL) além do Schmidt–Appleman, contatos ADS-B reportam onGround também nas fases sintéticas de solo e a esteira ADS-B só nasce airborne de verdade; fumaça do motor intocada. Testes adsbLanding 8/8, collisionVolumes 11/11, typecheck completo limpo (só bun:test pré-existente).

## v2.73.1 — 2027-01-02

Som de ambiente/aeronave desde a abertura: unlock do áudio na primeira interação qualquer + indicador enquanto bloqueado

BUG simulador abre sem som de ambiente/aeronave. CAUSA RAIZ: o FlightAudio só nascia em ações específicas (tecla fora de campo, clique no canvas, botão direito que alterna) e o AudioContext ficava suspenso pela política de autoplay do navegador — clicar em botões/painel/gavetas/controles de tela não desbloqueava; o ATC, em outro caminho, funcionava. Agravante: no update do som, o throttle por ctx.currentTime retornava antes do ensureRunning, e com o contexto suspenso o currentTime congela em 0, então nunca tentava retomar. Correção: áudio criado já na abertura do voo, unlock em captura na primeira interação qualquer (pointerdown qualquer botão inclusive sobre overlays, keydown, touchstart), ensureRunning antes do throttle, mudo existente respeitado na criação. Indicador discreto 'CLIQUE OU TECLE PARA ATIVAR O SOM' enquanto o navegador segurar o contexto (some ao desbloquear; não aparece com mudo ligado), clicável para desbloquear. ATC, rádio, laboratório e perfis intocados.

## v2.73.0 — 2027-01-02

Botão direito em qualquer lugar da tela de voo alterna mouse-controle ⇄ cursor livre + HUD ligável/desligável (tecla 0 e botão)

BUG botão direito só perto do HUD. CAUSA RAIZ: pointerdown/contextmenu viviam só no canvas WebGL; painel, gavetas, menu e janelas por cima capturavam o clique, e o botão direito só alternava onde o clique atravessava até o canvas — perto do HUD (pointer-events-none). Agora o tratamento é global na tela de voo, sem menu de contexto, preservando: pan da câmera dos destroços com botão direito, SLEW sem alternar, campo editável e link com menu do navegador, Inspector/hangar intactos (sem engine vivo). Cursor some no mouse-controle e volta no cursor livre, como antes; toque no celular intocado. HUD: tecla 0 (todas as letras já têm função; 0 livre ao lado do 9/spoiler) e botão HUD no menu + lingueta discreta na borda direita que continua visível com o HUD desligado; estado persistente (sbvs-hud-on, padrão ligado, reset End religa). Desliga só a simbologia verde do HUD — avisos críticos (estol, pull up, míssil, fogo etc.), painel, faixa de armamento e status continuam. Botão só aparece em aeronave com HUD. Ajuda (H) documenta os dois. Testes rightClick 6/6.

## v2.72.0 — 2027-01-02

Camada de aviação no mapa: aeroportos e radiofaróis/auxílios (VOR, NDB, DME, TACAN) ligável/desligável

Fonte OurAirports navaids.csv (domínio público/Unlicense, sem chave; ~11 mil auxílios em ~231 países: VOR, VOR-DME, VORTAC, TACAN, DME, NDB, NDB-DME — a fonte não tem ILS, waypoints/fixes nem aerovias; OpenAIP ficou de fora por ser CC BY-NC e exigir conta/chave). Servidor indexa e responde só o entorno em /api/navaids (mesmo padrão de /api/airports). No mapa: botão AVIAÇÃO persistente (ligado por padrão, preservando os marcadores de aeroporto existentes sem duplicar), símbolos aeronáuticos por tipo, densidade por zoom, ficha com identificador/frequência/aeroporto associado ao clicar ou passar, legenda e atribuição. Testes navaids 4/4, typecheck completo limpo (só bun:test pré-existente).

## v2.71.0 — 2027-01-02

Log de atualizações no hangar: histórico completo de versões desde o início do projeto, com busca e filtro

Histórico reconstruído dos commits reais do repositório (196 commits desde 26/11/2026): era sem numeração, introdução da versão semântica v2.1.0 em 28/12/2026 e todas as versões até a atual. Painel no hangar carregado sob demanda, versão atual marcada. Mecanismo para as próximas: entrada nova no topo de src/lib/changelog.ts e do CHANGELOG.md a cada versão (instrução também no buildInfo.ts).

## v2.70.0 — 2027-01-02 · `22493a4`

Head tracking no cockpit: opcao persistente desligada por padrao, camera frontal so ao habilitar/ativar, processamento local MediaPipe Face Landmarker Apache-2.0 via CDN (bundle ~152KB, WASM ~9,5MB, modelo ~3,76MB em cache) com FaceDetector nativo como reserva, sem identificar/gravar/enviar imagem; calibracao centrar persistente, sensibilidade/suavizacao/inversoes/limites/zoom nas Opcoes; olhar esquerda/direita/cima/baixo, aproximar p/ frente com lean+FOV sem atravessar painel, deslocamento pequeno do olho; so vista cockpit, soma com W/S/A/D, celular/desktop ~11-15 deteccoes/s, aba oculta pausa e desliga camera, desligar apaga tracks; fallback gracioso sem camera/permissao/modelo; testes headTracking+headLook 14/14, Next compilou e TypeScript passou (build local parou em DATABASE_URL ausente), tsc completo so bun:test pre-existente

## v2.69.0 — 2027-01-02 · `bc6f53b`

Framework Inspector elemento GLB x metrica da simulacao: vinculo dentro da articulacao (manifesto/catalogo/historico sem formato paralelo, salvar no catalogo vale em voo), catalogo de metricas (manche/pedais, manete/N1/RPM, mistura/carburador/afogador/passo preparados sem fonte = repouso documentado, flaps/trem/spoiler/freio/canopy/reverso, instrumentos velocidade/altitude/proa/VS/G/combustivel/AoA), limites de atuacao curso de entrada -> neutro/min/max/ganho/invertido/eixo/pivo/translacao; manche livre 2 eixos com diagonal: inclinacao composta limitada por cone (vetor limitado ao circulo unitario, diagonal cheia = eixo cheio), quaternion unico eixo horizontal perpendicular (sem torcao) no pivo da base (sem descolar); UI no laboratorio (metrica, limites, cone/inversoes, previa arfagem+rolagem), descoberta sugere manche/manete/controles de motor/pedais; voo alimenta metricas reais (manete/N1/instrumentos); testes metricBinding 5/5, suite aeronaves 83/83, typecheck completo limpo (so bun:test pre-existente)

## v2.68.0 — 2027-01-02 · `6774cbd`

Laboratorio de Audio completo: importar audio proprio com waveform em modal (arrastar inicio/fim + campos numericos, crossfade do loop assado no corte WAV, teto 30s/50MB), som aprovado salvo p/ aeronave no BANCO com historico de versoes por aeronave/canal (audio_sample_versions aditiva; reativar cria nova versao sem apagar historico, apagar remove so a versao; token admin do catalogo; corte local IndexedDB como reserva e export JSON levando o audio em base64); crossover procedural x arquivo por canal com previa ao vivo, relativo a mistura historica (padrao nao muda o voo); TODOS os sons ajustaveis no laboratorio (19 canais: motor/vento/rolagem/chuva/ambiente/chirp/impacto/trem/canopy/atuadores/torre/canhao/explosao/trovao/splash/quebra/alertas/radio/granizo/aviomica) com ouvir/volume/pitch/crossover e corte proprio por canal/evento/perfil valendo em voo; novos sons procedurais: canopy abrir/fechar tecla K + vento na cabine e cabine desabafada, atuadores flap/spoiler/freio, ambiente de torre na vista torre; testes customAudio 9/9, typecheck completo limpo (so bun:test pre-existente)

## v2.67.1 — 2027-01-02 · `54e2d57`

URGENTE voz ATC normal: causa real da voz fininha pos-v2.61.1 era a cadencia 2.0x em TODOS os caminhos (time-stretch forte afina mesmo com preservesPitch) multiplicada pelo pitchFactor por genero (fem ate 1,14 = rate 2,28; no caminho de buffer virava pitch-shift de verdade), u.pitch do TTS nativo com fatores e urgencia, e prosodia Azure com pitch +12%. Correcao: RADIO_RATE 1,15 cadencia de pessoa, pitch=1 e pitchFactor=1 em tudo (masc/fem so pela voz escolhida), buffer rate 1, prosodia pitch 0, slider TOM removido e rate salvo antigo 2.0 normalizado, banda de radio mais larga (HP 180/LP 4200 torre) e saturacao menor p/ nao cortar graves; testes atc 24/24, typecheck limpo

## v2.67.0 — 2027-01-02 · `810b0c8`

modelo dimensional do log/dashboard (warehouse leve, docs/log-modelo-dados.md): dimensoes conformadas dim_pilot/dim_aircraft/dim_airport por chave natural, fato fact_landing_attempt (touchdown/arremetida/sucesso c/ velocidade, razao de descida e autorizado), agregado agg_pilot_daily (dia x callsign) mantido incrementalmente na escrita em lote assincrona, velocidade maxima/media amostrada na sessao, dashboard /pilotos lendo agregado/dimensoes sem varrer evento cru, retencao e indices minimos documentados; typecheck completo limpo

## v2.66.0 — 2027-01-02 · `6747b0e`

Laboratorio de Audio em tela propria (/audio, seletor de aeronave, link no hangar c/ aeronave selecionada, voltar ao hangar) + log/dashboard de pilotos e eventos no banco (pilot_sessions + sim_events aditivas e tolerantes a ausencia: sessao entrou/saiu/duracao/callsign/aeronave/aeroporto/IP/config do voo/clima real ou simulado preset+parametros; linha do tempo connect/disconnect/tiro agregado/acerto/explosao/crash/splash/kill/morte/guerra/paz/help/radio/pedido e concessao de autorizacao/protocolo decolou-pousou autorizado ou nao e resposta ao ATC; janela /pilotos com stats, mais usados, comportamento por piloto, filtros tipo/piloto, exportar; escrita em lote assincrona fora do frame, retencao eventos 30d/sessoes 90d, IP so no log/janela, PILOT_LOG_TOKEN opcional); testes pilotLog 3/3, typecheck completo limpo (so bun:test pre-existente)

## v2.65.0 — 2027-01-02 · `6ee14b1`

MCP total - set_weather (controle total do clima: preset/live on-off, vento/rajada, temp/QNH/umidade, nuvens cobertura/base/topo/tipo, precipitacao tipo+intensidade, visibilidade, trovoada, turbulencia, transicao suave, validacao com erro claro, clima do Chris nas Opcoes prevalece ate F8) + get_weather detalhado; defeitos em tempo real inject_failure/clear_failures/get_failures (motor, fogo, trem travado, flap assimetrico, vazamento, eletrica, hidraulica, radio, gelo, pitot, freio, trim runaway; intensidade, fisica/painel/som/visual, camada separada do dano de colisao/guerra, REPARAR nas Opcoes); trafego total get_traffic (NPC/multiplayer/ADS-B/navios/limites), spawn_npc/command_npc/remove_npc (posicao/altitude/velocidade/rumo/rota/pouso/decolagem/circuito, limites 12 total/8 MCP), speak (texto vira voz sintetizada com efeito de radio, ATC/piloto, pt/en/es, masc/fem consistente); contrail a 43k sem triangulos (subdivisao densa perto da camera, ruido suave, emissao fina, cabeca sem cone, fumaca do motor intocada); azul em altitude (horizonte fisico/classico atravessa ar denso abaixo, haze do disco escala com altitude, fog classico mais azul) e chao continuo sem tile aparente (perspectiva aerea dissolve placeholder/emenda de LOD/linha de montagem com altitude/distancia, saia dos tiles dissolve); testes 9/9, typecheck completo limpo

## v2.64.0 — 2027-01-02 · `19343e6`

sons realistas em loop com amostras CC0 verificadas (Freesound, licencas em public/audio/README.md) - turbina por N1 com crossfade idle/militar/AB, vento por velocidade, rolagem, chirp de pneu por descida/peso, chuva; perfis de som por modelo/turbina (caca F-22/turbina, ataque TF34, jato grande, turboelice, pistao Cessna) tambem nas outras aeronaves; Laboratorio de Audio no hangar (ouvir/testar motor com N1, volumes/pitch por canal, crossfade, amostra on/off, perfil por aeronave, persistente + exportar/importar config, vale em voo); amostras MP3 em base64 texto decodificadas em runtime (conector UTF-8), 1,6MB total; partida/corte/granizo/reverso/impacto seguem sintetizados; testes audioProfiles 4/4, typecheck completo limpo

## v2.63.0 — 2027-01-02 · `9ab8bba`

opcao Respawn automatico ao morrer (padrao ligado, comportamento atual; persistente nas Opcoes) - desligado fica nos destrocos sem timer, camera livre orbit/zoom/pan em torno do acidente (arrastar orbita, roda/pinch zoom, botao direito/meio/Shift pan, duplo clique reenquadra), tarja AERONAVE PERDIDA explica e ENTER/botao RENASCER AGORA respawna quando quiser; religar retoma a espera; wreckCam puro testado 5/5, typecheck completo limpo

## v2.62.0 — 2027-01-02 · `04bafe1`

linguetinha das gavetas FIXA na mesma posicao aberta/fechada (so a seta inverte, gaveta desliza a partir dela, sem seta duplicada no canto); menu superior vira JANELA como as outras (mesmo visual/fonte/espacamento/bordas, botoes menores, fumê, ativo verde-claro, automatico E puxador preservado), handler p/ mover e docar em qualquer borda com orientacao adaptativa, fechado mesma linguetinha das gavetas, posicao salva e reset cobre; typecheck completo limpo

## v2.61.1 — 2027-01-02 · `20e683f`

CORRIGE voz fininha de bonequinho - preservesPitch SEMPRE ligado (desligar p/ diferenciar masc/fem transformava o rate 2.0 em tom dobrado, ininteligivel); caminho buffer sem rate 2.0; timbre natural, efeito de radio discreto mantido, masc/fem pela voz escolhida; typecheck completo limpo

## v2.61.0 — 2027-01-02 · `10df092`

clicar objeto no mapa segue com camera orbital (navio real/sintetico, NPC, ADS-B perto e distante so-dado, multiplayer, aeroporto OurAirports com marcador); alvo persistente fora do LOD, sumiu avisa e volta; controle continua no jogador (faixa na tela); fichinha janela completa (gaveta/mover/redimensionar/fechar/minimizar, posicao salva, reset cobre) com dados ao vivo real x simulacao; typecheck completo limpo

## v2.60.0 — 2027-01-02 · `066763e`

ATC em portugues/ingles/espanhol/misturado (cada estacao/aeronave com seu idioma consistente), vozes masc/fem por quem fala com emocao por urgencia, toda fala pelo efeito de radio; Azure neural oficial opcional via AZURE_SPEECH_KEY (F0 gratis) com fallback p/ voz fluida atual; typecheck completo limpo

## v2.59.1 — 2027-01-02 · `fad6665`

corrige erro de build da v2.59.0 (TS2353: getMapData devolvia slew mas a interface MapData nao declarava o campo; campo opcional adicionado, comportamento do SLEW intacto; typecheck completo e next build locais OK)

## v2.59.0 — 2027-01-02 · `bad52df`

modo SLEW (F9 ou botao SLEW discreto no mapa; controles de posicao/velocidade/altitude/rumo so aparecem com o slew ATIVADO, fora dele mapa normal sem poluicao): clique no mapa posiciona, PgUp/PgDn sobe/desce, setas deslocam fino no rumo, Q/E gira o rumo, Shift rapido; fisica do jogador suspensa no slew (mundo segue), sair voando no estado escolhido com motor ligado e trem/flaps/manete coerentes, velocidade no ar ajustada p/ 1,3x estol se pedida baixa demais, altitude limitada ao solo/teto; teleporte limpo (rastro apagado, protecao breve, pendentes MCP limpos, tiles/clima/navios/aeroportos recarregam por proximidade), banner na tela com estado+ajuda e entrada no cartao de controles; calculo puro em slew.ts com teste 5/5

## v2.58.3 — 2027-01-02 · `e45febc`

reset de janelas traz os controles de tela de volta (limpa sbvs-mobile-ctl-v2, religa showVirtualControls, VirtualControls reabre nas posicoes padrao dentro do viewport; loadPositions saneia posicao invalida/NaN que fazia o controle sumir, clamp anti-NaN, reclamp no visualViewport) + oceano sem retangulos (mar fundo/aberto OPACO no shader realista e em oceanAlpha — alfa 0,90 deixava tiles azul-claro vazarem como retangulos gigantes no Mar do Japao; tile de oceano sem imagem/com erro usa placeholder cor de mar, nao verde-terra; raso da costa segue translucido, seletor A/B preservado)

## v2.58.2 — 2027-01-02 · `696e8d4`

contrail refeito na logica do rastro de fumaca (fumaca do motor intocada): tira continua de vertices compartilhados em vez de quads independentes (eram os quadros/espiculas em curva, lateral virando por trecho), centro Catmull-Rom subdividido, lateral com transporte paralelo suavizado, camada unica de vapor com ruido pela coordenada de arco e borda corroída (sem linhas/quadros/espiculas), nascimento inercial amortecido igual a fumaca (ponto nasce 45% do desvio, depois fica no ar e advecta); mantidos nascimento continuo, Schmidt-Appleman, persistencia, desbaste longe e blackout opcional da v2.58.1

## v2.58.1 — 2027-01-02 · `8a96dde`

contrail sem as 4 linhas pretas de contorno (bordas das fitas halo+nucleo/vortice dissolvem: perfil smoothstep alpha+derivada zero na borda, halo mais estreito/tenue, saida premultiplicada no composer, cor HDR modulada pela luz do dia p/ nao misturar p/ baixo contra o ceu; mesmo padrao na condensacao do fx) + opcao Efeito de G no piloto (blackout +G/red-out -G, padrao ligado, persistente; desligado tela limpa sem mudar fisica/dano por G)

## v2.58.0 — 2027-01-02 · `eb76bf2`

navios AIS real (Open Waters AIS anonimo, caixa ~150km ao redor da aeronave, cache/coalescencia/backoff no servidor, dedupe por MMSI) identificados como AIS REAL com nome/tipo/tamanho + sintetico de porto onde nao ha cobertura AIS identificado como SIMULACAO (ancorado/canal, deterministico); modelo procedural por tipo/dimensoes, esteira de espuma, extrapolacao SOG/COG, LOD modelo perto/contato no mapa longe, opcao liga/desliga

## v2.57.0 — 2027-01-01 · `1fbed7b`

pistas de todos os aeroportos (OurAirports dominio publico, ~86,5 mil aeroportos/~50 mil pistas) por streaming de proximidade: servidor mantem indice em cache 1x/dia e responde so os proximos (raio 350km), cliente nunca baixa o mundo; perto (<=150km, teto 40) plato achatado + pista pousavel com linha central, longe marcador no mapa; cabeceira sem coordenada sintetizada de centro+rumo+comprimento

## v2.56.0 — 2027-01-01 · `5c1cfd9`

uma etiqueta por aeronave sem acumular (etiqueta viajava no pool ADS-B) + etiqueta do jogador nas vistas externas + contrail nasce continuo em fita de vapor (cabeca viva, emissao fina perto, segmentos so longe) + ADS-B 500km ao redor da aeronave E da base (rotacao de centros 250NM na mesma cadencia, LOD: modelo/etiqueta so perto, distante so dado no mapa)

## v2.55.0 — 2026-12-31 · `c30a621`

responsivo completo da tela de voo (painel, controles mobile, gavetas e janelas adaptam a qualquer tela/orientacao sem tampar o centro)

## v2.54.0 — 2026-12-31 · `d599b49`

painel de instrumentos redesenhado estilo F-15 generico (carcaca, glareshield, bezels parafusados, ADI/HSI, fitas IAS/ALT, coluna de motor) + controles mobile redesenhados (comeca fechado no puxador discreto, manche/manete/PTT com handle deslocavel, armas na borda so selecionam e so FOGO atira, gavetas GUERRA e AERONAVE movimentaveis semitransparentes) + reverso na manete abaixo do idle no solo

## v2.53.7 — 2026-12-31 · `7f00cfc`

display auxiliar com xizinho para fechar - X no painel em voo e em cada janela do /aux (horizonte, telemetria, radar, mapa, armamento, piloto automatico, FMC), com barra para reabrir/mostrar todas

## v2.53.6 — 2026-12-31 · `aedc253`

fumaca inercial na trajetoria do mundo - emissao amortecida pela trajetoria prevista, nao sacode junto com a aeronave na turbulencia

## v2.53.5 — 2026-12-31 · `054ae43`

chuva volta a ser gotas visiveis no ambiente como no inicio (8-13 m/s, riscos curtos variados, sem paralelogramos); removido spray/nevoa difusa; sem gotas no para-brisa/vidro do cockpit nem dentro (fade 7-16 m na cabine)

## v2.53.4 — 2026-12-31 · `90089d2`

chuva so spray sutil no ambiente - removidas gotas do para-brisa/vidro do cockpit (nem por fora nem dentro); spray ambiente e exclusao do volume da cabine mantidos

## v2.53.3 — 2026-12-31 · `c1edf3b`

turbulencia realista - regional decai com altitude ate ~zero acima das nuvens (sem piso eterno a 35-40 mil pes), parada no solo = zero (rolando pequeno e suave), camera sem sacudida no solo, sacolejo desce rapido ao sair da celula, dano de CB perceptivel no nucleo sem morte instantanea; cabine enxergavel mantida

## v2.53.2 — 2026-12-31 · `9338ecb`

tecla/botao de qualquer item de gaveta alterna pelo estado visivel - gaveta fechada (so lingueta) R/M/J/Y/U/OPCOES abre, aberta fecha de volta p/ a gaveta no estado anterior, rolada desenrola, desligada liga ja aberta; registro central no DrawerPanel + drawerKeyAction puro testado

## v2.53.1 — 2026-12-31 · `d47fd78`

restaura gotas de chuva - ambiente spray/nuvem fraca mantido e gotas no para-brisa pelo lado de fora (mascara mais estreita acima do painel, alpha sutil); na cabine chuva ambiente excluida do volume do olho (fade 7-16 m), nunca dentro do cockpit

## v2.53.0 — 2026-12-31 · `7e1c7d1`

chuva spray fino difuso sem paralelogramos (gotas 6,5-11 m/s, riscos curtos variados, nevoa difusa); chama de dano continua em fita poucos metros sem bolotinhas, depois so fumaca continua; turbulencia forte sacode aeronave/vista externa, cabine sutil firme

## v2.52.1 — 2026-12-31 · `87c787d`

corrige typecheck AnimationLab channel capturado em constante (handle arvore, Ctrl desenho, remocao neve/chuva vidro ja na teste)

## sem versão — 2026-12-31 · `f5d76bb`

remove acumulo visual de neve/gelo nas asas e chuva no vidro por dentro do cockpit (gelo fisico/anti-gelo mantidos), sem nova versao

## v2.52.0 — 2026-12-31 · `8b0c201`

Inspector mao livre/janela - sem Ctrl arrastar gira/move objeto, segurar Ctrl desativa orbita e ativa desenho sem mover, soltar volta; dica na tela e cursor

## v2.51.1 — 2026-12-31 · `b36f2d0`

corrige typecheck AircraftInspector subtreeIds luzes/exaustoes separados

## v2.51.0 — 2026-12-31 · `5fa5564`

Inspector/Laboratorio handlezinho em cada elemento separado por tipo (articulacoes, luzes, exaustoes) - arrastar cima/baixo reordena (semelhantes juntas, Alt+setas tambem), soltar sobre outro agrupa em arvore indentada com recolher/desagrupar; mesmo movimento na arvore = mesmo canal e curso 0-100% do keyframe distribuido em fatias sequenciais pelos elementos da arvore (redistribuir manual tambem); ordem+parentId salvam na sessao/config/manifesto do catalogo e entram no historico com descricao propria

## v2.50.0 — 2026-12-31 · `5e253bb`

Inspector renomear sem botoes - caixinha preenchida com nome atual, cursor no fim sem selecionar tudo, clicar fora/Enter salva se mudou (sem mudanca nao faz nada), Esc cancela; setinhas estilo Word no topo DESFAZER/REFAZER com tooltip e desabilitado, Ctrl+Z desfaz e Ctrl+Y/Ctrl+Shift+Z refaz (pendente da vista isolada ou historico persistente, inclusive renomear salvo por acidente)

## v2.49.0 — 2026-12-31 · `4be5ca7`

refletores altos do patio - quatro mastros sobre o saguao apontados para o patio (nunca para a pista, sem ofuscar pouso), acesos a noite com SpotLight + cone volumetrico suave + poca de luz no concreto, intensidade pelo dark do crepusculo

## v2.48.0 — 2026-12-31 · `7089652`

display auxiliar celular/tablet/outro PC na mesma sessao (pareamento sem login: codigo temporario uso unico 5min + QR local + aprovacao no principal, permissoes por dispositivo so-ver/armamento/autopilot, revogar a qualquer momento, registro de quem conectou; responsivo com horizonte/telemetria/combustivel/radar/mapa/armamento/autopilot, FMC futuro; ninguem pilota nem dispara pelo display)

## v2.47.0 — 2026-12-31 · `a09c1e6`

Inspector vista isolada - corte por contorno desenhado alem do plano: tres ferramentas claras PLANO / MAO LIVRE (laco) / JANELA (retangulo arrastado); desenha sobre o objeto isolado, previa do pedaco de dentro em vermelho, cancelar contorno/Esc, nomear partes A (fora) e B (dentro), confirmar separa pendente desfazivel; regiao persistida como prisma no espaco local do mesh (sessao/catalogo/historico) e refeita igual ao recarregar

## v2.46.0 — 2026-12-31 · `a306bb0`

Inspector vista isolada reorganizada e clara (cabecalho OBJETO ISOLADO - so ele visivel, resto oculto nao apagado; passos 1 elemento selecionado, 2 o que fazer com abas SEPARAR/CORTAR mostrando so a funcao ativa, 3 pendente; renomear so com selecao, checkboxes so no separar, textos curtos; rodape coerente sem botao extra - sem pendente so VOLTAR/MOSTRAR TUDO, com pendente desfazer/refazer, SALVAR E CONTINUAR, SALVAR E MOSTRAR TUDO, DESCARTAR; ajuda/coordenadas/avisos/raio-X escondidos durante isolamento p/ nao sobrepor; janelinha arrastavel pela alca/titulo para qualquer lado, posicao lembrada na sessao)

## v2.45.1 — 2026-12-31 · `1df6807`

Inspector renomear direto na hierarquia igual Windows (seleciona o no e clica de novo no nome ja selecionado - clique espacado, nao duplo clique rapido - abre caixinha de texto ali mesmo na hierarquia e na lista da vista isolada, com check verde para salvar e X para cancelar; Enter confirma, Esc cancela; check renomeia e SALVA na hora pelo mesmo caminho do SALVAR SEPARACAO - sessao + historico no banco, restauravel - inclusive fora da vista isolada; X/Esc nao altera nada; dica de uso sob a hierarquia)

## v2.45.0 — 2026-12-31 · `be07e9b`

historico completo do Inspector no banco (tabela inspector_history + rota /history com token admin; aba HISTORICO agrupada por dia com data/hora e descricao de cada alteracao - separar/cortar/renomear, poses/keyframes, camera do cockpit, luzes, escala; registro automatico com snapshot completo, fallback local; restaurar qualquer ponto cria nova entrada sem apagar historico, desfazer/refazer mesmo depois de salvar; sessao salva tambem guarda versoes anteriores) + keyframes do mesmo no numa unica animacao (trilha curso%->angulo interpolada, preset porta do trem fechada-aberta-fechada-aberta-fechada sincronizada ao trem, editor no SIMPLES e CLASSICO, manifesto/sessao/historico persistem)

## v2.44.0 — 2026-12-31 · `4c99348`

meteoros por efemerides (chuvas anuais nas datas reais pelo radiante/altura - Perseidas, Geminideas, Quadrantideas, Eta Aquarideas, Leonidas etc - esporadicos aleatorios pos-meia-noite e bolido ocasional verde-azulado por composicao/velocidade com rastro persistente; taxa visivel por escuridao/nuvens/Lua/poluicao luminosa estimada/altitude; opcao liga/desliga + intensidade nas Opcoes, resumo da chuva dominante) + arco-iris corrigido (gradiente espectral continuo violeta-anil-azul-verde-amarelo-laranja-vermelho, primario vermelho fora/violeta dentro, secundario invertido bem mais fraco, bordas suaves sem corte duro; ordem e calculo da dispersao, intensidade configuravel 0-200% nas Opcoes)

## v2.43.0 — 2026-12-31 · `fc8c945`

Inspector nomeia as DUAS partes ao separar/cortar e renomeia qualquer no na janela de edicao (separar: parte que sai + nome do que fica/restante opcional; cortar: campos rotulados PARTE A que fica e PARTE B vermelha que sai; pendentes e salvas com A/B/que-fica editaveis; botao RENOMEAR SELECIONADO p/ qualquer no, original vira renameOnly persistido; os dois nomes gravados na definicao e reaplicados na carga - sessao/config/catalogo - sobrevivem a recarregar; rotacao do Inspector nao mexida)

## v2.42.0 — 2026-12-31 · `07c1762`

NPC e ADS-B com GLB do catalogo inteiro (casamento automatico por ICAO/descricao/operador: exato > familia proxima indicada com ≈ > generico; A319 nao vira B737 havendo Airbus, B38M/E195 pelo codigo e pintura; modelo novo carregado entra sem codigo novo; procedural e placeholder enquanto carrega, opcao Trafego so com GLB nas Opcoes p/ quando catalogo completo; heli incluido, teto 14 instancias textura limitada, retry apos falha)

## v2.41.1 — 2026-12-31 · `9a10e6f`

Inspector volta a rotacionar livre com botao esquerdo (arrasto manual em captura no viewport inteiro, orbita mesmo sobre fundo de toolbar/painel isolado, direito pan, roda zoom, toque/pinca OrbitControls, clique/raio-X/corte nao capturam); hierarquia so rotaciona p/ mostrar elemento mantendo exatamente distancia/zoom atuais (zoom so roda/controle)

## v2.41.0 — 2026-12-31 · `86ca38a`

NPC decola no eixo da pista (entrada perpendicular pelo conector, portao estrito de alinhamento, aborto fora do pavimento, spawn orientado); jogador local com prioridade absoluta sobre MCP (trava por canal, pendente velho descartado por idade/barreira de spawn, motor desligado nao reacende, indicador quem comanda + botao/F8 retomar-liberar sem desconectar telemetria); saguao e hangares do Santos Dumont de volta (corredor operacional estreito nao exclui mais terminal/hangares OSM, reserva procedural elegante acesa a noite so some com cobertura OSM real de terminal+hangares, detalhe entra no LOD na hora)

## v2.40.1 — 2026-12-31 · `b441247`

corrige typecheck do relay MCP (o possivelmente undefined em mcpRelayTools pick)

## v2.40.0 — 2026-12-31 · `691cac4`

MCP relay na nuvem sem programa local e sem Tailscale (navegador conecta para fora em /api/mcp-relay, cliente MCP conecta em /api/mcp com token do hangar, fila no Postgres existente) mantendo ponte local/Tailscale como segunda opcao no hangar; mcp/server.mjs ganha modo relay

## v2.39.0 — 2026-12-31 · `9e40551`

cortar mesh de verdade a partir do plano vermelho visivel no 3D (planos YZ/XZ/XY, slider desloca o plano no 3D em tempo real, inclinacao, lado B destacado em vermelho, previa do pedaco separado; sem mesh clicado corta o maior mesh do objeto isolado, inclusive o proprio objeto isolado sendo mesh)

## v2.38.0 — 2026-12-31 · `db75c9e`

sem quadrado no horizonte em qualquer altitude (degrade radial do solo p/ cor exata do disco + anel z10 + disco 900km), Inspector direcao do olhar da camera do cockpit (inclinacao/guinada com previa), ajuda/coordenadas empilhadas sem sobreposicao e hierarquia enquadra elemento girando camera p/ angulo visivel

## v2.37.0 — 2026-12-31 · `1c3b532`

menu superior fumê translúcido em gaveta + botão CONTROLES DE TELA no menu (liga/desliga controles do celular, persistido)

## v2.36.0 — 2026-12-31 · `82ff399`

MCP pelo hangar (ligar/desligar, token com gerador, endereco da ponte, status conectado, instrucoes; persiste, ?mcp=TOKEN legado), /health na ponte e correcao do bind SIM_MCP_HOST (tailnet)

## v2.35.1 — 2026-12-31 · `afc008c`

MCP alcancavel via Tailscale (bind tailnet ou tailscale serve HTTPS, token obrigatorio, sem internet publica)

## v2.35.0 — 2026-12-31 · `2752034`

aeroporto de volta (polygonOffset/reverse-Z), terminal reserva imediato, fachadas variadas e janelas discretas, luzes de borda azul-violeta, biruta mesmo lado, NPC sem travar nem nascer em predio, pouso ADS-B no eixo/ponto de toque, reverso bem alto 5-10s

## v2.34.0 — 2026-12-31 · `f6babb0`

MCP do simulador (servidor local mcp/server.mjs + ponte no navegador com token): informacao completa (telemetria, guerra/armamento, clima, aeroportos, trafego NPC/multiplayer/ADS-B, eventos) e controle completo (pilotagem, autopilot por alvos p/ IA piloto/navegador, armas, ATC com mensagens/autorizacoes/comando de trafego)

## v2.33.0 — 2026-12-31 · `ad441d4`

aviso de aeronave perdida vira tarja vermelha logo acima do dashboard (centro livre p/ ver explosao/destrocos); agua: impacto forte desfaz a aeronave conforme a velocidade e, quando nao desfaz, segue deslizando pela inercia com arrasto/spray e afunda devagar (nunca bate e para)

## v2.32.1 — 2026-12-31 · `0d711fd`

zoom-out da explosao rapido, de uma vez, ate ~500 m do impacto (de perto a explosao pesa e o display fica lento)

## v2.32.0 — 2026-12-31 · `20de406`

ao colidir/explodir a camera afasta em zoom-out suave (~2,6x em ~2s, centrada no impacto; no cockpit o olho sai da cabine) p/ ver a explosao de longe, e volta ao renascer

## v2.31.1 — 2026-12-31 · `0cbeda9`

turbina/ambiente sem cortes (buffer de saida 250ms, compressor sem bombeamento com headroom, vozes emissoras ociosas fora do grafo, teto de emissores/one-shots, parametros 14Hz) e turbina acaba apos colisao/explosao (sem piso de ganho com motor morto, silencio travado ate renascer)

## v2.31.0 — 2026-12-31 · `b03c56d`

Santos Dumont detalhado - terminal/hangares do OSM com fachada de aeroporto sobre o satelite transmitido, destrutiveis, sem duplicar procedural

## v2.30.0 — 2026-12-31 · `45672f5`

ADS-B acompanhado/marcado nunca some (permanencia nas Opcoes), tiles seguem o voo acompanhado, reverse-Z anti-flickering do oceano, menu superior fumê com puxador, luzes de pista azul-roxo redondas so a noite, biruta fora da pista

## v2.29.1 — 2026-12-31 · `c6a62c6`

sem retangulo esbranquicado no mar - plano do oceano vira disco circular com alfa sumindo em degrade radial longo (52-68,5 km) em todos os modos, e o disco do horizonte mistura p/ a cor do fog pela MESMA curva FogExp2 da cena (densidade real passada por quadro): fog so acaba no horizonte, sem limite visivel

## v2.29.0 — 2026-12-31 · `cf0e075`

Inspector vista isolada corta o mesh de verdade em duas partes (plano eixo+posicao, malha recortada com atributos interpolados, dois nos nomeados, desfazer/refazer, plano persistido na definicao e reaplicado na carga)

## v2.28.11 — 2026-12-31 · `7bd7864`

refino das janelas noturnas - ciclos de 40-80 min por janela, mudancas espacadas no mesmo predio (tipicamente uma por vez, no maximo poucas, em tempos diferentes, nunca em bloco)

## v2.28.10 — 2026-12-31 · `7209f4a`

predios a noite com so parte das janelas acesa (ocupacao 18-42% por predio), temperatura de cor variada (amarela bem quente, amarela menos quente, branca neutra e branca fria) e acende/apaga bem lento e aleatorio em ciclos de 25-50 min, acesa por muitos minutos, sem pisca-pisca

## v2.28.9 — 2026-12-31 · `80fe1a8`

icone (i) na barra de titulo das Opcoes liga/desliga as descricoes de cada item; desligado, detalhe so no tooltip ao passar o mouse; preferencia gravada

## v2.28.8 — 2026-12-31 · `61f7542`

recolhimento automatico do menu superior como opcao (gavetinha desligada: aproxima o mouse do topo aparece, afasta recolhe; abinha MENU continua, clique fixa aberto) + janela de opcoes com o dobro da largura (660) e redimensionavel pela alca do canto (tamanho gravado, duplo clique volta ao padrao)

## v2.28.7 — 2026-12-31 · `bd27972`

icone representativo na abinha da gaveta quando o nome esta desabilitado (radar, mapa, opcoes, radio, relogio/clima, luzes, pontuacao, ATC, trafego ADS-B, acompanhando); nome continua no hover

## v2.28.6 — 2026-12-31 · `bd4b34d`

cabecalhos das janelinhas quebram linha ao diminuir a janela - botoes reorganizam e a setinha de recolher continua aparecendo (radar, mapa, radio e demais PanelShell, opcoes, cartao ADS-B)

## v2.28.5 — 2026-12-31 · `03fb2d5`

gotas so no vidro do para-brisa (mascara em arco do desenho da janela, vedacao na borda, fora do vidro nada; gota translucida com brilho especular, sem chuva dentro da cabine; mascara acompanha a cabeca)

## v2.28.4 — 2026-12-31 · `aafe915`

todas as janelinhas como o radio - rolam p/ cima virando faixa quando flutuantes e p/ o lado quando encaixadas na lateral (RollUp/RollToggle compartilhados; radar e opcoes ganham o botao de recolher; estado rolado gravado)

## v2.28.3 — 2026-12-31 · `bea7a9c`

abinha da gavetinha so quando recolhida; aberta recolhe pelo botaozinho no cantinho da janela, sem abinha duplicada

## v2.28.2 — 2026-12-31 · `552cb8a`

setinha do mouse invisivel no modo pilotagem com mouse (volta ao sair do modo/dispose)

## v2.28.1 — 2026-12-31 · `27d414d`

abinhas das gavetinhas sem nome por padrao (so puxador + setinha, nome no hover/tooltip), opcao nas configuracoes p/ nomes fixos na aba fechada; gaveta aberta nunca mostra nome na aba

## v2.28.0 — 2026-12-31 · `9e41cc2`

chuva no para-brisa (gotas molham e escorrem p/ tras com a velocidade, gravidade parado), fumaca de dano continua em fita sem bolotinhas, adveccao unificada esteira/contrail/condensacao/fumaca (nasce na trajetoria, entrainment gradual p/ o mesmo vento do voo)

## v2.27.1 — 2026-12-31 · `df8002a`

Sem domo cinza acima da tempestade (45–60 mil pés: céu limpo/escuro)

Bug do Chris: acima da tempestade, faixa azul no horizonte cortava abruptamente p/ domo cinza, mesmo a 45/60 mil pés com lua e estrelas. Causas: (1) overDome era hemisfério chapado seguindo a câmera, borda dura no horizonte; (2) céu físico (skyRadiance) recebia cloud01 cheio em qualquer altitude — o cinza acompanhava o observador. Correções: overDome vira shader com fade vertical longo perto do horizonte (some no horizonte, cheio só acima); cloud01 efetivo do céu físico escala com (1-aboveK) e refresh ao cruzar o teto; applyAboveCloud todo quadro p/ setEnvironment não ressuscitar o cinza entre recálculos. Acima do teto: céu limpo/escuro, camada cinza fica embaixo.

## v2.27.0 — 2026-12-31 · `24a1195`

Gelo visual nas asas, crescendo gradual e realista com a formação

Pedido do Chris junto ao dano ambiental: gelo aparece no modelo, não só físico/numérico. Acréscimo irregular no bordo de ataque das asas (raiz->pontas, chifre superior), estabilizador (congela antes), deriva e nariz; geada na superfície superior. Começa película translúcida brilhante (clear ice), engrossa e vira camada branca fosca irregular (rime); cada grumo com limiar próprio, cobertura se espalha aos poucos; derrete na ordem inversa com anti-gelo/ar quente. Acompanha troca p/ GLB. Lógica de crescimento pura (iceGrowth) com testes; geometria criada uma vez, por quadro só escala/opacidade.

## v2.26.1 — 2026-12-31 · `4688fd5`

Profundor sempre normal de avião, sem tecla/botão de inverter

Pedido do Chris: remover a inversão do profundor (tecla I). Seta p/ baixo = profundor levanta e a aeronave sobe; seta p/ cima = profundor p/ baixo e desce. Vale p/ setas, mouse-controle e manche virtual; removidos campo invertPitch, tecla I, selo INVERTIDO/PADRÃO do cockpit e prop invertPitch do Stick3D. Ajuda atualizada.

## v2.26.0 — 2026-12-31 · `046b80f`

TESTAR LUZES na área 3D, alça nas linguetinhas, menu superior em gavetinha por clique, turbina sem cortes, gestos touch na câmera externa

Pedidos do Chris (31/12/2026):
- Botão TESTAR LUZES também na toolbar da área 3D do Inspector (mantido o do laboratório), mesmo estado.
- Gavetinhas: linguetinha ganha alça (grip); arrastar p/ cima/baixo move a gaveta ao longo da lateral p/ organizar ordem/posição (moveTabY puro + teste); clique sem arrastar abre/fecha como antes.
- Menu superior vira gavetinha que abre/fecha só por CLIQUE na linguetinha MENU; removido o abrir ao aproximar o mouse (hover no topo), que aparecia na frente ao clicar em outra janela.
- Som da turbina cortado/horrível (rádio ok): limitador agressivo (ratio 9/threshold -13) bombeava com emissores/boom e cortava a turbina -> compressor suave só anti-clipping; loop de ruído com fade que clicava a cada volta -> crossfade com amostras além do fim (loop perfeito); ganhos/playbackRate sorteados a 20 Hz (tremolo) removidos; AudioContext latencyHint playback. Pool de emissores e anti-pipoco preservados.
- Celular, visão externa: 1 dedo arrasta orbita ao redor da aeronave, pinch aproxima/afasta (touchCam puro + testes; pointermove + touch-action none no canvas; mouse igual).

Testes puros novos/atualizados validados isolados (touchCam 3, drawer 9). App não executado localmente.

## v2.25.0 — 2026-12-31 · `8fba248`

Oceano realista A/B (fosco, cor por costa, glint espalhado)

Pedido do Chris (proposta de 27/12/2026): costa/oceano estranho e
artificial, camada do mar reflexiva demais. De aeronave o oceano não
reflete o céu como espelho — é superfície fosca que espalha a luz, com
a cor da água e, no máximo, brilho do Sol espalhado por ondulações.

Seletor "Oceano (A/B)" nas Opções, trocável em voo sem mover a câmera,
com FPS médio ao lado p/ medir o custo de cada modo na mesma cena:
- REALISTA (novo padrão): shader sobre o material padrão — roughness
  0,38, metalness 0, ambiente quase nulo (0,08) olhando p/ baixo;
  cor/alfa pela máscara de oceano que o terreno já calcula p/ a rampa
  da costa (raso claro e transparente mostrando areia/satélite, fundo
  escuro quase opaco até ~900 m da costa, some sobre terra sem invadir
  a praia); espuma fina animada só na linha de contato; ondulações
  procedurais em duas escalas rolando em sentidos opostos (+ miúda)
  quebrando o glint do Sol em glitter espalhado; céu só de raspão
  (Fresnel, perto do horizonte); detalhe some com a distância — de
  altitude fica variação ampla de tom. Sem textura nova: a máscara
  existente sobe como DataTexture só quando muda.
- FOSCO: o plano da etapa 8 (roughness 0,45, opacity 0,42).
- ESPELHO: o clássico pré-etapa 8 (roughness 0,07, metalness 0,1,
  opacity 0,5) — referência do problema.
- SATÉLITE: sem plano, a água é a textura dos tiles (disco do
  horizonte distante continua fechando o fundo).

Voo longo/curvatura respeitados: plano do mar em todo modo mapa segue
a câmera SEMPRE (antes só com a curvatura ligada — desligar a
curvatura em voo longo perdia o mar), snap em múltiplos de 1024 m,
período exato das ondulações (vetores de onda inteiros sobre a grade)
e do normal map (16 m): o padrão não nada nem salta ao reposicionar,
longe da origem inclusive; shader usa coordenada local do plano
(precisão float32 folgada). Curvatura d²/2R vale p/ todos os modos.
Normal map agora é textura própria por material (compartilhada, o
repeat dos lagos mandava no período do oceano).

Limitações honestas: cor por distância da costa da máscara (célula de
200 m, transição suave bilinear), não batimetria por pixel; fora da
máscara (50 km) e longe da câmera o mar vira fundo uniforme e o disco
do horizonte fecha; espuma é banda animada por ruído, não arrebentação
modelada; lagos mantêm o material clássico; sem reflexo de nuvens no
mar (de propósito — é o pedido).

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o
head v2.24.0 (f965bce, gavetinhas reconciliadas sobre o voo longo); teste puro novo ocean.test.ts 6/6
(modos/padrão, material não-espelho, alfa raso×fundo×terra, Fresnel
só de raspão, espuma só na contato, fade/snap); suíte sim completa
308/308 (scripts/test-flight.mjs). App não executado; entrega só vale
com deploy Ready no preview (sbvs-teste) — commit aguardando Ready,
produção/main intocada.

## v2.24.0 — 2026-12-31 · `a431976`

Oceano realista A/B (fosco, cor por costa, glint espalhado)

Pedido do Chris (proposta de 27/12/2026): costa/oceano estranho e
artificial, camada do mar reflexiva demais. De aeronave o oceano não
reflete o céu como espelho — é superfície fosca que espalha a luz, com
a cor da água e, no máximo, brilho do Sol espalhado por ondulações.

Seletor "Oceano (A/B)" nas Opções, trocável em voo sem mover a câmera,
com FPS médio ao lado p/ medir o custo de cada modo na mesma cena:
- REALISTA (novo padrão): shader sobre o material padrão — roughness
  0,38, metalness 0, ambiente quase nulo (0,08) olhando p/ baixo;
  cor/alfa pela máscara de oceano que o terreno já calcula p/ a rampa
  da costa (raso claro e transparente mostrando areia/satélite, fundo
  escuro quase opaco até ~900 m da costa, some sobre terra sem invadir
  a praia); espuma fina animada só na linha de contato; ondulações
  procedurais em duas escalas rolando em sentidos opostos (+ miúda)
  quebrando o glint do Sol em glitter espalhado; céu só de raspão
  (Fresnel, perto do horizonte); detalhe some com a distância — de
  altitude fica variação ampla de tom. Sem textura nova: a máscara
  existente sobe como DataTexture só quando muda.
- FOSCO: o plano da etapa 8 (roughness 0,45, opacity 0,42).
- ESPELHO: o clássico pré-etapa 8 (roughness 0,07, metalness 0,1,
  opacity 0,5) — referência do problema.
- SATÉLITE: sem plano, a água é a textura dos tiles (disco do
  horizonte distante continua fechando o fundo).

Voo longo/curvatura respeitados: plano do mar em todo modo mapa segue
a câmera SEMPRE (antes só com a curvatura ligada — desligar a
curvatura em voo longo perdia o mar), snap em múltiplos de 1024 m,
período exato das ondulações (vetores de onda inteiros sobre a grade)
e do normal map (16 m): o padrão não nada nem salta ao reposicionar,
longe da origem inclusive; shader usa coordenada local do plano
(precisão float32 folgada). Curvatura d²/2R vale p/ todos os modos.
Normal map agora é textura própria por material (compartilhada, o
repeat dos lagos mandava no período do oceano).

Limitações honestas: cor por distância da costa da máscara (célula de
200 m, transição suave bilinear), não batimetria por pixel; fora da
máscara (50 km) e longe da câmera o mar vira fundo uniforme e o disco
do horizonte fecha; espuma é banda animada por ruído, não arrebentação
modelada; lagos mantêm o material clássico; sem reflexo de nuvens no
mar (de propósito — é o pedido).

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o
head v2.23.0 (7e10f61, gavetinhas); teste puro novo ocean.test.ts 6/6
(modos/padrão, material não-espelho, alfa raso×fundo×terra, Fresnel
só de raspão, espuma só na contato, fade/snap); suíte sim completa
292/292 (scripts/test-flight.mjs). App não executado; entrega só vale
com deploy Ready no preview (sbvs-teste) — commit aguardando Ready,
produção/main intocada.

## v2.24.0 — 2026-12-31 · `f965bce`

Gavetinhas reaplicadas sobre o voo longo (reconciliação)

A etapa das gavetinhas (commit anterior, rotulada v2.23.0) foi empurrada
em paralelo com a Frente 10 (voo longo, também v2.23.0, ca4f82e) e caiu
sobre ela com page/MapView/OptionsPanel/engine ainda baseados na
v2.22.0, sobrescrevendo as mudanças do voo longo nesses quatro arquivos.

Este commit reaplica as gavetinhas sobre o head do voo longo, fundindo
os dois lados (merge em três vias sobre a base v2.22.0; único conflito
foi o pan do mapa, resolvido mantendo o panCenter novo — que já
normaliza a longitude — junto do mercDeltaX do antimeridiano no desenho)
e sobe a versão para v2.24.0 p/ desfazer a colisão de numeração.

Nada muda de comportamento em relação aos dois commits anteriores: voo
longo completo (setLongFlight, toggle nas Opções, antimeridiano) +
gavetinhas laterais em todos os painéis, F7 silenciando só o rádio,
atalhos de tempo removidos, recolher do rádio sem sumir e mapa
centrando na aeronave sem salto para São Paulo.

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre a
árvore fundida; suíte sim completa 302/302 (scripts/test-flight.mjs,
inclui longFlight + drawer + mapPan). App não executado; entrega só vale
com deploy Ready no preview (sbvs-teste) — commit aguardando Ready,
produção/main intocada.

## v2.23.0 — 2026-12-31 · `7e10f61`

Gavetinhas laterais, F7 silencia só o rádio, mapa sem salto p/ SP

Cinco pedidos do Chris (31/12/2026):

1) Atalhos de teclado de acelerar/diminuir o tempo REMOVIDOS ("besteira,
quase não uso"): K (velocidade do relógio), -/= (±1h), 0 e Shift+=/Shift+/
(hora real) saíram do motor, da ajuda e dos títulos dos botões. A função
continua nos botões do painel RELÓGIO & CLIMA e das Opções (1×/60×/600×,
±1h, AGORA) — só o atalho de teclado acabou.

2) F7 silencia SÓ o rádio/voz ATC (torre, pilotos, Live ATC), sem tocar
motor/ambiente/armas — o mute global continua no backquote. Indicador
visual: botão RÁDIO MUDO (F7) na barra, selo RÁDIO MUDO + botão no
cabeçalho do rádio, entrada na ajuda (H). Persistido entre voos; os dois
mutes se compõem (desmutar um não desmuta o outro) e mixer/processador
nascem já respeitando o estado salvo. F7 estava livre (F2 motor, F3/F4
QNH, F6 anti-gelo).

3) Bug do rádio recolhido: recolher chamava setRadioOpen(false) e a página
escondia o painel inteiro — sumia em vez de recolher. Agora recolhido/
expandido é estado próprio do painel, separado da visibilidade (J/botão
RÁDIO): recolher deixa cabeçalho ou linguetinha da gaveta p/ reabrir, e
Enter no chat envia e recolhe (não some mais).

4) Interfaces como gavetinhas laterais, sistema comum reutilizável
(src/lib/drawer.ts puro + src/components/DrawerPanel.tsx): qualquer
painel arrastado até perto da borda esquerda/direita encaixa magnético
como gaveta ali (brilho na borda indica o ímã), com linguetinha de 30px
para fora com o nome do painel; apertar a lingueta desliza p/ dentro/
fora com animação de 300ms. Gaveta aberta arrastada p/ longe da borda
destaca e flutua no meio, ou vira gavetinha do outro lado se soltar
perto da outra borda; arrastar na vertical desliza ao longo da borda.
Botão de gaveta no cabeçalho encaixa/destaca sem arrastar. Aplicado a
TODOS os painéis: radar, mapa, luzes, pontuação/status, relógio/clima,
tráfego real ADS-B, rádio, Live ATC, opções e cartão de acompanhamento
ADS-B. Posição/estado/lado persistem por painel (localStorage), posições
antigas são aproveitadas, RESET (End) volta ao padrão flutuante, largura
limitada a 94vw no mobile.

5) Bug do mapa: abrir e arrastar saltava para São Paulo. Causa: centro
inicial fixo em SP (-23.43,-46.47) e centerRef.current = center a cada
render resetava o centro vivo p/ o estado velho. Agora abrir o mapa
centra na posição atual da aeronave (ou do voo ADS-B acompanhado) e
volta a seguir; o arrasto é relativo ao centro capturado no pointerdown
+ deslocamento total do mouse (src/lib/mapPan.ts puro), sem salto onde
quer que esteja. Toque também arrasta (touch-action none no canvas).

Limitações honestas: ajuda (H) e barra superior continuam fixas (não são
painéis arrastáveis); gaveta recolhida mantém o conteúdo montado (rádio
segue recebendo, radar segue desenhando) só fora da tela; painéis
encaixados do mesmo lado podem se sobrepor na vertical (cada um guarda
sua altura, sem empilhamento automático).

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o head
v2.22.0 (107b12e); testes puros novos drawer.test.ts 8/8 (ímã, tela
estreita, encaixar/flutuar, deslizar, destacar, trocar de lado,
saneamento) e mapPan.test.ts 8/8 (centro na aeronave, sem salto,
direções, reversível, antimeridiano); suíte sim completa 286/286
(scripts/test-flight.mjs), rádio 22/22, ATC 46/46. App não executado;
entrega só vale com deploy Ready no preview (sbvs-teste) — commit
aguardando Ready, produção/main intocada.

## v2.23.0 — 2026-12-31 · `ca4f82e`

Frente 10: voo longo Rio–Tóquio (antimeridiano, escala, origem flutuante, destino)

O mundo não acaba mais no aeroporto de partida. Cruzar o Pacífico era
parede: longitude passava de 180 (meteorologia e ADS-B rejeitados pelas
APIs), tile x saía de [0, 2^z) (provedores e proxy rejeitavam imagem e
relevo), a escala geográfica ficava congelada na latitude de partida
(~12% de erro Rio→Tóquio), as coordenadas de milhões de metros tremiam
no float32 da GPU e o destino não tinha platô nem pista utilizável.

Antimeridiano (correção, sempre ligada): longitude normalizada p/
[-180, 180) em merc/unmerc/toLatLon, índices de tile desenrolados
posicionam as cópias do mundo em continuidade e o wrap/clamp acontece
só na busca/cache (tileUrls, ElevationCache, Black Marble), mapa (M)
com delta pelo caminho curto, célula de meteorologia vizinha dos dois
lados e rastro sem salto. Meteorologia do observador confirmada e
estendida: o centro da busca ADS-B também segue o observador (antes
buscava p/ sempre ao redor da partida).

Escala por latitude: GeoFrame reancorável — quando o erro de escala
passa de 3% ou a âncora fica a 900 km, a âncora geográfica passa p/ a
aeronave com a escala da latitude atual, sem mover nenhuma coordenada
de mundo (sem teleporte visual, multiplayer x/z intacto, NPC/armas/
esteira nem percebem). Tiles preservam textura e só reposicionam/
refazem a malha; platôs dinâmicos são refeitos. Respawn restaura o
mapeamento original exato da partida. Aviso discreto no rádio a cada
reancoragem.

Origem flutuante de render: longe da origem (>50 km), cena e câmera
são deslocadas pelo mesmo vetor (grade de 8.192 m) só durante o
desenho, com o uniform de curvatura acompanhando — imagem idêntica,
números pequenos p/ GPU, fim do tremor. Shaders que tratavam atributo
como mundo (sombra/cortina, esteira, luzes noturnas, nuvens) passaram
pelo modelMatrix. Perto da origem o deslocamento é zero: render
clássico exato, voo local intocado.

Destino utilizável: aeroporto do catálogo dentro de 150 km ganha
platô achatado no nível real + pista desenhada sobre a imagem, e
contexto de solo ADS-B (freio/pátio) também no destino. Haneda
(RJTT/HND) entrou no catálogo com as 4 pistas da base OurAirports —
destino do Rio→Tóquio e partida completa do hangar. Plano do mar em
todo modo mapa (decolar do interior e cruzar o Pacífico também tem
oceano; sobre terra fica sob o terreno).

Toggle em Opções "Voo longo", ligado por padrão, com estado ao vivo
no hint (posição, âncora, reancoragens, erro de escala, deslocamento
de render, catálogo mais perto); desligado = escala fixa da partida
e render clássico p/ A/B (o wrap fica sempre).

Limitações honestas: reancoragem refaz a malha dos tiles no lugar
(engasgo breve a cada ~900 km/escala, sem re-download); deck/luzes do
aeroporto de partida continuam estáticos nas coordenadas originais —
voltar pousando em casa depois de reancorar pode desalinhar o deck da
imagem (respawn realinha tudo); destino tem platô+pista desenhada,
sem terminal/luzes de pista próprias; prédios OSM já construídos não
são reposicionados na reancoragem (os novos nascem certos); NPC do
circuito continua no aeroporto de partida. Testes puros novos
(longFlight.test.ts) simulam a rota Rio→Haneda pelo Pacífico com
continuidade, wrap e reancoragens; app não executado nesta etapa.

## v2.22.0 — 2026-12-31 · `107b12e`

Frente 9: danos ambientais (granizo, CB, gelo, raio, wind shear)

O perigo mora onde a célula está: o mesmo campo de células do radar
WX/sombra/cortina (etapa 9) agora cobra de quem atravessa — fora da
célula não há granizo nem gelo de nuvem, mesmo com trovoada no clima
regional. Novo módulo puro src/sim/envDamage.ts amostrado no ponto da
aeronave, cobrando na saúde contínua por peça da Frente 7.

Granizo: intensidade × velocidade² × exposição, por peça — canopy e
bordos de ataque/superfícies primeiro, tanque/trem recolhido fora;
desacelerar e sair da célula salva, núcleo rápido sustentado arranca
o canopy. Turbulência de CB: rajada vira G extra no passo estrutural
(estrutura enfraquecida cede) + fadiga direta em turbulência severa
crescente com a velocidade — reduzir p/ penetração preserva. Gelo:
acumula em nuvem úmida perto do nível de congelamento (chuva
congelante forma mesmo abaixo da base), degrada sustentação/arrasto
e sobe a velocidade de estol (ângulo de estol cai no flightModel)
até sair da nuvem, descer p/ ar quente ou ligar o anti-gelo novo
(F6, bordos aquecidos: corta formação e derrete o acumulado). Raio:
exposição acumulada no núcleo/perto do CB derruba rádio (tráfego some
do fone) e sistemas por um tempo e marca a fuselagem — sem explodir
ninguém. Wind shear/microburst: célula convectiva precipitante perto
do solo gera outflow + downdraft como vento de verdade no modelo —
na final é ganho de proa seguido de perda; arremeter salva.

Meteorologia sem inventar dado: /api/weather estendida com o perfil
Open-Meteo (freezing_level_height, cape, lifted_index,
convective_inhibition e níveis de pressão 1000–300 hPa com
temperatura/umidade/nuvem/vento/altura geopotencial) — temperatura
no nível, nível de congelamento e energia convectiva saem do perfil
quando existe (código WMO 96/99 já diz granizo observado). Sem
perfil (clima simulado do hangar/offline/campo ausente), estimativa
documentada por lapse rate de 6,5 °C/km e convecção estimada de
trovoada/granizo/turbulência — o resumo nas Opções diz "perfil
estimado" × "perfil Open-Meteo".

Vale p/ jogador, NPC do circuito e cópia ADS-B rompida (mesmo campo,
tripulação liga anti-gelo ao perceber formação, rádio avisa granizo/
shear/gelo/raio; emergência da Frente 7/8 assume se o dano cruzar).
Avisos de rádio + HUD (GRANIZO, WIND SHEAR, GELO %, RÁDIO FORA).
Toggle em Opções "Danos ambientais", ligado por padrão; desligado =
clima só visual/clássico p/ A/B (gelo acumulado derrete).

Limitações honestas: perfil é do ponto do observador (Open-Meteo não
dá sondagem por célula — a localização vem das células, o perfil
vertical é regional); granizo em suspensão só no núcleo de CB acima
do nível de congelamento; raio é exposição acumulada determinística,
não sorteio por quadro; NPC/cópia não desviam da célula por conta
própria (sofrem e avisam; desvio meteorológico do piloto automático
fica p/ depois); multiplayer remoto simula o próprio dano no dono.

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o
head v2.21.0 (30b0649, conferido arquivo a arquivo); teste puro novo
envDamage.test.ts 8/8 (localização na célula, granizo por peça ×
velocidade², estresse CB, gelo/anti-gelo, raio/rádio, shear,
perfil × estimativa, integração desviar × atravessar); suíte sim
completa 270/270 (scripts/test-flight.mjs). App não executado;
entrega só vale com deploy Ready no preview (sbvs-teste) — commit
aguardando Ready, produção/main intocada.

## v2.21.0 — 2026-12-31 · `30b0649`

Frente 8: ruptura ADS-B com Mayday e fantasma translúcido

Desenho do Chris (30/12/2026): intacta, a aeronave ADS-B segue o dado
real suavizado; ao sofrer dano/colisão local, a cópia local assume a
física e diverge da trajetória real — piloto automático levando ao
aeroporto mais próximo em emergência, rádio Mayday pedindo direção,
torre liberando pista e tráfego abrindo caminho. Checkbox ao
acompanhar: simulado avariado ou voo real fantasma translúcido.

Como funciona: em guerra declarada (em paz o tráfego real é protegido
por padrão — hp restaurado e a torre cobra quem atirou), o primeiro
acerto ROMPE em vez de apagar: nasce uma cópia na pose/velocidade do
dado real daquele instante, com a spec da identidade escalada
(widebody ×1,6 voa com massa/área/estol do tamanho dele), dano
localizado por peça do acerto (Frente 7: furo onde pegou, peça
desprende no fim da saúde, fogo/vazamento/sistemas) e o MESMO
flightModel + piloto automático NPC da Frente 6, no mesmo ambiente
(vento por altitude, densidade, grip, esteira amostrada nos pontos
aerodinâmicos, LOD por distância). O modelo real vira fantasma
translúcido (rótulo FANTASMA — voo real) e continua seguindo o feed:
sinal some = só o fantasma some; sinal volta = fantasma reacende onde
o avião de verdade está; a cópia rompida nunca é teleportada.

Emergência: estabiliza (dano leve vira Pan-Pan e pousa sem pressa),
desvia p/ a alternativa adequada mais próxima do catálogo (pista que
comporta a categoria; sem motor, a alcançável no planeio pela polar),
desce em razão de emergência interceptando a rampa de 3°, espera
descendo em órbita se estiver alto demais p/ a distância, intercepta
a final, pousa (trem avariado baixa só até onde a saúde deixa),
sai da pista e para no pátio — ou a física acaba antes: tanque
vazando drena e o motor apaga, fogo se espalha, estrutura cede sob G,
explosão só no fim da cadeia (tanque em chamas ou velocidade ×
combustível no impacto). Rádio: "Mayday, Mayday, Mayday" pedindo
direção, torre vetora e libera a pista com equipes acionadas, manda
o tráfego do circuito abrir caminho (NPC na final arremete, quem
espera no solo segura) e cobra quem atirou na frequência — de novo
se continuar atirando na emergência.

Checkbox no cartão de acompanhamento alterna a câmera entre a cópia
simulada avariada (padrão, com dano/alternativa/divergência no
cartão) e o fantasma real. Contatos físicos (esteira, contrail, som
das outras aeronaves, boom, radar/mapa) passam a ser da cópia, com o
fantasma à parte no radar/mapa p/ ver a divergência crescer. Toggle
em Opções "Ruptura ADS-B (Mayday + fantasma)", ligado por padrão;
desligado volta ao tráfego real clássico (hp agregado) p/ A/B —
quem já rompeu continua até pousar, nada volta ao feed por teleporte.

Limitações honestas: combustível real desconhecido (cópia nasce com
62% declarados); helicóptero ADS-B rompido voa com física de asa fixa
da spec mapeada; alternativa só entre aeroportos do catálogo no raio
(ativo + vizinhos com pista procedural), fora disso pouso forçado
onde a física acabar; NPC só cede pista se a alternativa for o
aeroporto ativo do circuito; colisão jogador×cópia separa o jogador
(cópia não é empurrada, como remoto); sem extintor/corte manual —
fogo se resolve pousando antes da cadeia ou esvaziando o tanque.

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o
head v2.20.0 (5f4eead, conferido arquivo a arquivo); teste puro novo
adsbRupture.test.ts 9/9 (portão paz/guerra, spec escalada, alternativa
pista+planeio, severidade, perfil, roteiro de rádio, divergência e
integração: cópia 737 com leme avariado estabiliza, desvia e pousa
pela física com o piloto NPC); suíte sim completa 262/262
(scripts/test-flight.mjs). App não executado; entrega só vale com
deploy Ready no preview (sbvs-teste) — commit aguardando Ready,
produção/main intocada.

## v2.20.0 — 2026-12-31 · `5f4eead`

Frente 7: dano localizado completo (saúde contínua por peça)

"Metralhadora acertando o leme destrói o leme; no profundor, o
profundor — nada aleatório." O projétil já testava os volumes por
peça (etapa 5), mas o efeito era hp agregado com estágios fixos
(55%/30%) arrancando peça de lista fixa e perna do trem sorteada.
Agora cada peça tem saúde contínua 0..1 (novo módulo puro
src/sim/partDamage.ts): leme, profundor, semiasas/flaps, fuselagem,
motor, tanque, trem e canopy. A energia do acerto se reparte pelas
peças que moram no volume atingido (asa guarda tanque/flap, deriva é
leme+cone) e a eficiência interpola — sustentação assimétrica,
autoridade de arfagem/guinada, empuxo e hidráulica acompanham a
saúde; o piloto (jogador ou automático do NPC) compensa com o que
restou ou perde o eixo pela física. A peça só desprende no fim da
saúde, e é a peça certa. Tiro só em superfície de comando cobra menos
do hp agregado (tira o leme, não derruba a aeronave por hp).

Estados intermediários emergem da conta: avariada voável, pouso
forçado, fogo localizado que se espalha p/ peças vizinhas se houver
combustível (tanque seco não pega fogo; fogo sem combustível apaga),
estrutura enfraquecida cedendo sob G (puxar G numa asa furada arranca
a asa; voar suave preserva), perda de sistemas (rádio — tráfego some
do fone; hidráulica — comandos pesados, trem/flap lentos; trem do
lado do impacto, sem sorteio). Explosão é só o fim da cadeia: tanque
em fogo intenso sustentado rompe, ou velocidade × combustível no
impacto final; hp zerado por tiros cai despedaçando sem bola de fogo.

Visual conta o estado: furo/rasgo preso ao modelo onde o tiro pegou
(jogador, NPC e remoto), vazamento de combustível em fita do tanque
com taxa pelo furo e pela pressão (nível), parando ao esvaziar — e
drena o tanque real do jogador e do NPC; óleo/fumaça do motor por
dano, fogo localizado na peça. NPC: piloto automático compensa,
declara Mayday, abandona o circuito e tenta pouso forçado na pista
(torre libera); motor morto/tanque vazio = sem empuxo. Multiplayer: a
peça viaja codificada no campo weapon do sync ("bullet:fin", cabe
nos 24 chars, sem migração de banco) e o receptor aplica na peça
certa; colisão aeronave×aeronave e raspão também machucam a peça do
contato. Som de impacto da v2.17 reutilizado com material/direção da
peça. Toggle em Opções "Dano localizado completo (por peça)", ligado
por padrão, com resumo da pior peça; desligado volta aos estágios
clássicos p/ A/B. Reaplicado sobre a v2.19.0 do Inspector sem tocar
nos arquivos dele.

Limitações honestas: ADS-B ruptura é a etapa seguinte (aeronave real
segue protegida/intacta); NPC em modo cinemático (toggle Frente 6
desligado) mostra fogo/vazamento mas não perde eixo nem pousa forçado
pela física; dano do remoto é simulado pelo dono (aqui só o visual do
acerto); sem extintor/corte de combustível manual ainda — fogo se
resolve pousando antes da cadeia completar ou esvaziando o tanque.

Evidência: typecheck completo isolado (tsc --noEmit) limpo sobre o
head v2.19.0; teste puro novo partDamage.test.ts 10/10 (leme/
profundor isolados, asa+vazamento/pressão, motor/canopy, fogo
espalhando e explodindo só no fim da cadeia, tanque seco, G em
estrutura enfraquecida, hp por peça, sistemas, codificação
multiplayer); suíte sim completa 253/253 (scripts/test-flight.mjs).
App não executado; entrega só vale com deploy Ready no preview
(sbvs-teste) — commit aguardando Ready, produção/main intocada.

## v2.19.0 — 2026-12-31 · `62c2152`

Inspector: separar elemento/mesh em nó novo nomeado (vista isolada)

Pedido do Chris: ao tratar um objeto, abrir visualização 3D só dele,
isolado do resto, separar ali o mesh e voltar ao objeto total já com o
elemento separado junto — podendo dar o nome do novo nó.

Fluxo: nó selecionado → ISOLAR OBJETO (cartão da hierarquia ou toolbar)
→ resto do modelo oculto, câmera enquadrada no objeto, orbit normal e
MODO RAIO X funcionando dentro. Na vista isolada: selecionar mesh por
clique no 3D, pela lista de elementos (com busca por nome, caminho na
hierarquia do selecionado e olhinho p/ ocultar o que atrapalha) ou
marcando vários meshes p/ um mesmo nó novo; campo NOME DO NOVO NÓ;
SEPARAR ELEMENTO; DESAGRUPAR FILHOS (cada filho vira nó próprio
nomeado, renomeável na lista de pendentes); desfazer/refazer; renomear
e reagrupar separações já salvas. SALVAR SEPARAÇÃO grava na sessão;
SALVAR E VOLTAR retorna ao objeto total com o elemento separado
selecionado na hierarquia; VOLTAR SEM SALVAR desfaz tudo e restaura o
estado anterior (visibilidade e câmera inclusive).

Separação lógica persistida (o GLB não é alterado): definição em
LabConfig.separations (src/lib/aircraft/separationDef.ts, puro) flui
pela sessão, SALVAR/LER CONFIG, GLB+CONFIG e manifesto do catálogo
(validação tolerante; manifesto antigo sem o campo segue válido;
articulação presa ao nó novo é aceita na validação). Aplicada na carga
do modelo por reparenting em runtime (separation.ts), antes do
ArticulationEngine — no Inspector, no visual do catálogo e no GLB do
Registry — então o nó novo é calibrável/articulável no LABORATÓRIO
(SIMPLES/CLÁSSICO, REPOUSO/ACIONADO, keyframes) como qualquer nó.
Um mesh: nó novo herda a transformação/pivô do mesh. Vários: pivô no
centro da caixa conjunta. Endereçamento por nome+ancestrais+ocorrência
(homônimos distinguidos), aplicação idempotente, origem ausente é
pulada com aviso, nunca quebra a carga.

Limitações honestas: separação não é física no arquivo (GLB exportado
segue original; a separação vai na config/manifesto e é reaplicada na
carga); mesh com skinning/bones ou clipe de animação preso ao nó de
origem pode não acompanhar como esperado; reagrupar separação que veio
do manifesto só some de vez salvando no catálogo (a sessão guarda as
adições/renomeações).

Evidência: typecheck completo isolado (tsc --noEmit) limpo; teste puro
novo separation.test.ts 7/7 (separar, idempotência, homônimos,
multi-mesh+undo, reagrupar, saneamento, round-trip do manifesto);
testes existentes relevantes 100/100 (articulation, catalog,
inspectorPick, poseCalibration, buildInfo). App não executado; entrega
só vale com deploy Ready no preview (regra do Chris, 31/12/2026) —
aguardando confirmação.

## v2.18.0 — 2026-12-31 · `92f1681`

Frente 6: NPC com física e inteligência (mesmo flightModel do jogador)

O tráfego do circuito não é mais cinemático por waypoints: cada NPC voa
pelo MESMO flightModel.stepFlight do jogador, pilotado por piloto
automático puro novo (src/sim/npcPilot.ts, sem THREE, testável em node)
que gera comandos pitch/roll/yaw/manete/freio/esterçamento/flap/trem/
spoiler. Inércia, vento por altitude, esteira amostrada nos pontos
aerodinâmicos, trem por pontos de contato, dano (autoridade/empuxo/
arrasto assimétrico, toque duro e raspagem machucam) e som pelo spool
real emergem das mesmas contas do jogador.

Inteligência: circuito retangular dimensionado p/ o raio de curva físico
na velocidade da categoria (o diagonal antigo mandava o 737 a 130 m/s,
raio ~5 km, não fechava com inércia), separação (reduz atrás de quem vai
à frente, desvia/sobe em conflito, para no táxi), arremetida se pista
ocupada, tráfego à frente na final ou aproximação instável (torre avisa
no rádio), táxi/alinhamento/rollout com freio progressivo e curvas por
física, altitude mínima sobre o terreno à frente fora da final.

LOD por distância ao observador: perto (<2,5 km) todo quadro com
subpassos de 240 Hz igual ao jogador; médio (2,5–8 km) piloto/física a
20 Hz com subpassos de 120 Hz; longe (≥8 km) 8 Hz com subpassos de
60 Hz (solo nunca abaixo de 120 Hz). Mesmo corpo rígido contínuo, só a
cadência muda; desenho interpolado entre passos reais, sem teleporte.
flightModel ganha env.substepHz opcional (ausente = 240 Hz clássico
exato; servo FBW limitado pela taxa p/ estabilidade em 60 Hz).

Toggle em Opções "NPC com física e inteligência", ligado por padrão;
desligado volta ao NPC cinemático clássico (mesmo circuito novo) p/ A/B.
Snapshot expõe estado + LOD atual dos NPC.

Limitações honestas: C172 do modelo sem geometria tem margem de empuxo
mínima — sobe porpoisando no efeito solo, voa o padrão baixo e arremete
na final instável em vez de pousar (teste documenta; não finge pouso).
Toque do 737/A-10 a até ~70 m do eixo e vy até -5,5 m/s nas tolerâncias
medidas. Massa do NPC fixa (85% combustível, hélice 50%), sem consumo.
Sem desvio de defesa/SAM (sem dados no traffic). Multiplayer/ADS-B
seguem como estavam.

Evidência: typecheck completo isolado (tsc --noEmit) limpo; teste puro
novo npcPilot.test.ts 9/9 (circuito inteiro 737/A-10 só com comandos do
piloto, vento cruzado 8 m/s, LOD, passo longe estável, separação,
manete); testes existentes relevantes 57/57 (flightModel, buildInfo,
wake, soundField). App não executado; entrega só vale com deploy Ready
no preview (regra do Chris, 31/12/2026) — aguardando confirmação.

## v2.17.2 — 2026-12-31 · `04c7559`

corrige TODOS os erros de tipo que quebravam o build da Vercel desde a v2.6.0

Os 14 deploys da teste (v2.6.0–v2.17.1) falharam no type check do
Next.js e o preview ficou preso na v2.5.0. Typecheck completo
(tsc --noEmit sobre todos os fontes + tipos de rota do Next)
apontou 8 erros reais em 3 arquivos; todos corrigidos sem mudar
comportamento pretendido:

- horizonRender.ts:65-66 (erro atual do build): conversão de T
  genérico p/ ShaderMaterial/SpriteMaterial não compila; checagem
  da flag isShaderMaterial/isSpriteMaterial por tipo estrutural.
- poseCalibration.ts: angleForCmd passa a aceitar channel opcional
  (os testes passam {channel, ...cal}; 5 erros TS2353). Sem efeito
  em runtime: o canal já era ignorado pela função.
- world.ts refreshPhysical: a variável local `sun` (cor do Sol,
  SunColor) sombreava a luz direcional `sun`; sun.color/sun.intensity
  caíam no objeto de cor e a luz nunca recebia a cor/intensidade
  físicas. Renomeada p/ sunCol: agora a luz recebe o que o código
  sempre pretendeu (única mudança de comportamento, é a correção
  do bug que o erro de tipo denunciava).

Evidência: tsc --noEmit (TypeScript 5.9.3, tsconfig do projeto,
todos os .ts/.tsx incl. testes e tipos gerados de rota) sai limpo,
exit 0, sobre os fontes baixados da teste em 792a2fa. App não
executado localmente; entrega só vale com deploy Ready no preview
(regra do Chris, 31/12/2026).

## v2.17.1 — 2026-12-31 · `792a2fa`

ADS-B: tempo do tráfego não congela sem sinal (dedupe de stale, extrapolação, backoff, fontes com cooldown)

Bug relatado em 31/12/2026: "sem sinal e reconectando, com o tempo
parado, ultimamente tem acontecido". Causa no código: quando as fontes
caíam/limitavam, a rota devolvia o cache velho (stale, sem prazo) e o
cliente reingeria o MESMO snapshot a cada poll de 3 s como dado novo —
lastFix/lastOk avançavam, o alvo de cada aeronave voltava p/ a posição
reportada antiga e o tráfego congelava/oscilava, com a idade zerada e
o painel sem contador. Agravantes: endpoint adsb.fi v2 lat/lon
depreciado (v3 é o atual), limite público de 1 req/s por IP com
429/4xx contando p/ restrição do IP (egress compartilhado da Vercel),
cache de só 2,5 s sem coalesce, e OpenSky anônima (400 créditos/dia
por IP, resolução 10 s) chamada a cada falha a cada 3 s — queimava a
cota e passava a dar 429 também. Sem timeout no fetch do cliente e
sem backoff: insistir só mantinha o bloqueio.

Correção:
- Protocolo com carimbo: cliente só ingere snapshot com `t`
  estritamente maior que o anterior (adsbFeed.ts puro). Stale/offline
  conta como "ainda sem sinal": idade real contando no painel
  ("reconectando há Xs · nova tentativa em Ys · posições
  extrapoladas"), sem reingerir nada.
- Tempo nunca congela: sem sinal, aeronave no ar extrapola por
  dead-reckoning com a velocidade conhecida até 3 min (antes sumia
  aos 25 s; razão vertical nivela aos poucos), painel/mapa/radar
  leem posição/altitude/velocidade extrapoladas, e na volta a
  correção pos→alvo é lenta p/ erro grande (0,15/s, converge em
  ~10–15 s sem teleporte; erro pequeno segue 0,55/s).
- Reconexão com backoff exponencial + jitter (4/8/16/32 s, teto
  60 s, ±25%), timeout de 15 s no fetch, anúncio anti-piscada
  (só após 15 s sem dado fresco) e aviso de reconectado.
- Servidor: adsb.fi v3 → adsb.lol (nova fonte pública, mesmo
  formato) → OpenSky por último, cada uma com intervalo mínimo e
  cooldown próprio após falha (429/403 esperam minutos, Retry-After
  respeitado, OpenSky 429 = 10 min p/ preservar créditos), timeout
  6 s/fonte, cache fresco 3,5 s com coalesce de pedidos simultâneos,
  stale só até 10 min e com seenSec envelhecido pela idade do
  snapshot; resposta offline traz retryAfterMs e status por fonte.

Testes puros novos (adsbFeed.test.ts, 7 casos: dedupe, backoff,
estado, correção lenta, extrapolação, seenSec, cooldown) validados
isoladamente com node:test. App não executado localmente.

## v2.17.0 — 2026-12-31 · `c0a4de3`

Frente 5: som das outras aeronaves + impacto/crack + híbrido (e anti-pipoco do ADS-B)

Som das outras aeronaves: pool de emissores das mais audíveis
(NPC do circuito, multiplayer e ADS-B; teto 4/6/8 por qualidade,
histerese anti-piscada) com turbina/hélice procedural por voz —
Doppler pela velocidade radial, distância pelo empuxo da ficha
(737 audível a quilômetros, C172 só perto), diretividade frente/trás
(escape atrás é rugido, fan na frente é assovio, hélice é pulsação),
absorção atmosférica por frequência/umidade/temperatura (longe perde
o agudo primeiro), pan pela direção, fonte atrás do ouvinte abafada,
cone de Mach calando quem vem supersônico. Parado na torre/pátio:
ouve quem passa, o toque + chiado de quem pousa (atraso distância/343),
o reverso no rollout e a corrida de quem decola. Regime do NPC vem da
fase do circuito; ADS-B/multiplayer não reportam manete, então o regime
é lido da física (razão de subida, aceleração, desaceleração no solo =
reverso). Acompanhado ADS-B continua sendo a fonte principal, sem dobrar.

Som de impacto (Frente 7): toda aeronave atingida soa — no cockpit,
tiro batendo na estrutura por condução pelo casco com timbre da peça
(canopy estilhaça agudo, asa ressoa, motor é denso, fuselagem é baque
surdo); de fora, estalos espacializados na outra aeronave com atraso e
absorção pela distância. Projétil supersônico passando perto sem
acertar faz o crack seco (uma vez por projétil/míssil hostil, pela
distância lateral real do segmento). Só os que batem/pasam perto.

Híbrido: arquitetura pronta p/ amostras reais em loop por regime
(idle/militar/AB + partida/corte one-shot) com crossfade e pitch pelo
RPM×Doppler, procedural recuando p/ camada física (vento/buffet/
reverso/absorção) quando houver banco; vale p/ jogador e p/ pool.
NÃO há amostras nesta etapa: nenhuma fonte de licença livre
verificável foi confirmada, nada foi baixado nem pago. O carregamento
está pronto e documentado (public/audio/engine/README.md +
manifest.json esperado); até lá o procedural melhorado assume e o
status aparece nas Opções. Toggle híbrido × procedural puro.

Anti-pipoco (bug relatado em 31/12, associado ao ADS-B) — causas no
código e correções: (1) boom sônico disparava com cooldown de só 4 s
por contato, sem limite global e furando o teto de vozes: jitter de
track/velocidade do feed perto da passagem virava salva de pá-pá.
Agora exige aproximação sustentada ≥1,2 s, Mach >1,04, ≤9 km,
cooldown 45 s por contato + 6 s global (e 5 s no próprio áudio).
(2) Buffers de ruído rosa/branco em loop sem crossfade clicavam a
cada volta (4 s/3 s) no fundo. (3) ~49 setTargetAtTime a 20 Hz sem
cache (quase mil automações/s) competindo com o quadro do ADS-B —
agora cache por parâmetro. (4) Raspão disparava playImpact a cada
90 ms (agora 380 ms, mais baixo) e impacto no casco tem throttle.
(5) Compressor virou limitador (soma de emissores não clipa) e vozes
one-shot ganharam teto duro. Pool de emissores é fixo e reutilizado:
nenhum nó novo por aeronave/quadro.

Toggles nas Opções, ligados por padrão: "Som das outras aeronaves"
(com emissores soando agora), "Som de impacto (tiro no casco + crack)"
e "Som híbrido (amostras + procedural)" (com estado do banco), p/ A/B
na mesma cena. Módulo puro novo soundField.ts (absorção, Doppler,
diretividade, ganho/seleção com histerese, regimes, timbre por peça,
crack, anti-boom) com testes node:test novos (soundField.test.ts,
9 casos) validados isoladamente. App não executado localmente.

## v2.16.0 — 2026-12-31 · `cdb516d`

Etapa 10: esteira de turbulência (vórtices) + esteira de condensação (contrail)

Frente 3, item 3 + Frente 8. Simular a causa, não desenhar o efeito:
a força da esteira nasce da sustentação real do momento e o risco no
céu só existe se o critério atmosférico mandar.

Vórtices/esteira: cada aeronave (jogador, NPC do circuito,
multiplayer, ADS-B próximo) deixa segmentos do par de vórtices de
ponta com circulação Γ = L/(ρ·V·b₀) — sustentação, velocidade e
configuração do momento (flap concentra o carregamento e encolhe o
b₀ efetivo). B737 em aproximação Γ≈320 m²/s descendo ≈2,2 m/s, C172
Γ≈42, caça a 5G Γ≈400, widebody ADS-B Γ≈830: categorias
leve/médio/pesado e a separação de aproximação emergem da conta.
Segmentos descem, derivam com o vento (vento cruzado limpa a pista),
afastam-se perto do solo (efeito solo, com vórtice-imagem na
amostragem) e decaem em 1–3 min (turbulência ambiente encurta).
Quem cruza amostra a velocidade induzida (Biot–Savart de segmento
finito, núcleo regularizado) nos pontos aerodinâmicos do
flightModel — semiasas, empenagem e deriva recebem o vento local e o
Δα diferencial vira o tranco de rolagem/arfagem/guinada, com o FBW
compensando com a autoridade que tem (atrás de pesado em Cessna, não
basta) e buffet na câmera. NPC sente banco/afundamento pela mesma
amostra; remoto/ADS-B geram, quem sente é quem está perto (no
multiplayer, cada cliente gera a esteira do outro e sente a dele).
Cordas brancas dos núcleos só quando o giro esfria o ar até o ponto
de orvalho do ambiente real (condensação da etapa 3): dia úmido
desenha e dá p/ desviar, dia seco a esteira é invisível e o tranco
surpreende.

Contrail: critério de Schmidt–Appleman (temperatura/pressão/umidade
no nível de voo + eficiência do motor por classe: bypass 0,36, jato
0,30, caça 0,24, pós-combustão 0,12) decide a formação — FL350 forma
abaixo de ≈−47,6 °C, FL300 normalmente não, no solo só abaixo de
≈−33 °C. Persistência e espalhamento pela supersaturação de gelo da
camada: ≥100% o risco persiste, alarga com o cisalhamento do vento
em altitude, desce um pouco com a esteira e vira cirrus; ar seco =
risco curto ou nenhum. Vale p/ jogador, NPC e ADS-B em cruzeiro.
Sem perfil vertical real na meteorologia do observador, o nível de
voo é estimado e documentado em wake.ts (temperatura ISA + anomalia
de superfície decaindo, pressão ISA×QNH, camada de umidade de gelo
~10,5 km alimentada por nuvem alta/cirrus + umidade de superfície) —
estimativa, não medição. Nada fixo: sem critério, sem risco.

Toggles nas Opções, ligados por padrão: "Esteira de turbulência
(vórtices)" (com trechos vivos e induzido atual) e "Esteira de
condensação (contrail)" (com margem do critério e umidade de gelo
estimada no nível), p/ A/B de FPS na mesma cena. Performance: teto
de segmentos por qualidade (esteira 450/750/1050, contrail
650/1050/1450), emissão por distância percorrida, LOD (esteira só
perto do jogador, contrail até 80 km espaçado), uma malha de fitas
p/ cada efeito com curvatura do horizonte da etapa 8.

Módulos novos wake.ts (puro: circulação, decaimento, Biot–Savart,
visibilidade por orvalho, Schmidt–Appleman, perfil estimado,
persistência, vento em altitude) e wakeFx.ts (segmentos/cordas/
fitas), testes node:test novos (wake.test.ts, 8 casos) validados
isoladamente. App não executado localmente.

Renumeração: preparada como 2.14.0 sobre a v2.13.0, aplicada sobre a
v2.15.1 (Inspector generalista REPOUSO/ACIONADO + raio X preservados;
merge de três vias, só buildInfo tinha mudado) e publicada como 2.16.0.

## v2.15.1 — 2026-12-31 · `67b5086`

modo raio X destaca o mesh em AMARELO no mouse over (legenda com nome da peca embaixo)

## v2.15.0 — 2026-12-31 · `f5d0695`

Inspector generalista (REPOUSO/ACIONADO, veiculos em geral) + modo raio X

Generalismo (autorizado pelo Chris em 31/12/2026):
- Calibracao por poses com vocabulario generico: REPOUSO = pose padrao do
  modelo, a que aparece quando abre (0 graus); ACIONADO = posicao ate onde
  a peca se move. O usuario diz se o repouso e o comando inicial ou final
  (trem que nasce baixado = FINAL), preservando o sentido sem inversao.
  Bipolares: repouso no centro, ACIONADO -/+ nos extremos.
- Tipo de veiculo no Inspector/catalogo: aeronave | carro | generico,
  com canais proprios (steering, wheel, hood), grupos/preset de carro
  (volante/direcao, rodas, portas, capo, porta-malas) e preset generico.
  Registros antigos sem vehicleType = aeronave; manifesto valida os
  canais/preset novos. Fisica de carro NAO entra nesta etapa: e o
  Inspector/catalogo aceitando e calibrando o veiculo.
- Modo CLASSICO intacto, faixa de keyframes editavel nos dois modos,
  padrao SIMPLES mantido. POSE_LABELS cobre gearNose/gearLeft/gearRight.

Modo raio X (identificacao): caixinha na area de visualizacao 3D; marcada,
hover no modelo destaca o mesh (emissivo temporario em clone + caixa,
material original restaurado) e mostra legenda embaixo com nome do no e
caminho. Desmarcada, nenhum destaque nem legenda.

Versao 2.15.0: 2.14.0 segue reservada a etapa 10 (vortices/contrail),
ainda nao aprovada e nao incluida aqui.

## v2.13.1 — 2026-12-31 · `340c258`

Inspector - faixa de keyframes editavel tambem no modo SIMPLES (movimento composto), como antes

## v2.13.0 — 2026-12-31 · `83ced84`

Etapa 9: radar WX orgânico + sombra de nuvem + chuva localizada

Frente 2 (radar/nuvens). Um campo só: a mesma célula que aparece na
cena é a que precipita, projeta sombra e aparece no radar — célula
vermelha no radar é a célula de chuva forte visível na cena, e nuvem
sem precipitação quase não aparece (radar vê precipitação, não nuvem).

Radar WX orgânico (fim das bolotinhas): textura 168×168 regenerada a
~4 Hz amostrando o campo de células como metaballs elípticos erodidos
por ruído ancorado no mundo, somados em Z linear com degradê contínuo
por refletividade em dBZ (Marshall–Palmer Z=200·R^1,6: verde nas
bordas, amarelo no meio, vermelho/magenta no núcleo de CB/granizo).
Varredura em leque de ±68° à frente da proa oscilando como antena
real, eco esmaecendo atrás do feixe; alcance selecionável como antes
(2–80 NM), tilt (−6°..+10°) e ganho (−12..+12 dB) ajustáveis na
própria janela do radar, com legenda dBZ. Tilt alto passa por cima da
chuva baixa, tilt baixo traz eco de solo perto do relevo; atenuação
ida+volta em banda X cria área cega atrás de célula muito forte.

Sombra da nuvem no solo: pegada de cada célula projetada ao longo da
direção do Sol (deslocamento = base/tan elevação, oposto ao azimute),
mancha elíptica suave drapada no terreno a 2 Hz com borda erodida pelo
ruído da mesma semente da célula, intensidade pela espessura ótica
(CB/cumulus denso forte, cirrus quase nada, stratus amplo), Sol baixo
= sombra longa e difusa, noite some, acompanha a deriva.

Precipitação localizada por célula (chuva/neve/granizo/congelante
conforme célula, código e freezing level estimado): cortina
translúcida da base ao solo em 2 quads cruzados instanced por célula,
pegada da célula, inclinada pelo cisalhamento, bordas erodidas,
estrias descendentes animadas em shader (neve lenta, granizo rápido),
sem partículas distantes. Ar seco abaixo = virga (evapora antes do
solo, pé dissolvendo). Lado do Sol prateado, contra o Sol escurece em
silhueta, e a sombra da nuvem continua no solo coerente com a
cortina; com o Sol atrás é onde o arco-íris da etapa 8 aparece (a
chuva direcional do arco agora lê só células que precipitam, com
intensidade pela taxa real). Dentro da cortina a precipitação em
partículas liga forte com o tipo da célula + turbulência; fora é
zero mesmo com tempo regional chuvoso (deck stratiforme fechado
mantém a garoa ampla sob a camada, como na vida real). Raios
crepusculares entre células ficaram fora desta etapa.

Toggles nas Opções, ligados por padrão: "Radar WX orgânico (mancha
em dBZ)" (desligado = bolotinhas clássicas) e "Sombra de nuvem +
chuva localizada" (desligado = sem sombra/cortina e chuva regional
clássica em todo lugar), p/ A/B de FPS na mesma cena.

Módulo puro novo wxField.ts (taxa por célula, dBZ, tilt/eco de solo,
atenuação, projeção de sombra, cortina/virga/cisalhamento,
precipitação local) com testes node:test novos (wxField.test.ts, 7
casos) validados isoladamente. App não executado localmente.

## v2.12.0 — 2026-12-31 · `92c7bb7`

Etapa 8: curvatura real do horizonte + ótica da precipitação

Frente 2, fases 5+6. A física local continua plana (pouso, colisão,
trem por perna, prédios — nada muda); só o render curva: terreno
(tiles e procedural), oceano, pistas/pátios de aeroportos vizinhos,
edificações, cidade/árvores procedurais, prédios OSM (encadeando a
fachada), nuvens (puffs e deck segmentado), luzes noturnas e
aeronaves NPC/multiplayer/ADS-B descem com a distância pela fórmula
real d²/2R no vertex shader (10 km ≈ 7,8 m, 50 km ≈ 196 m,
100 km ≈ 785 m), ancorado na câmera. Disco do horizonte distante em
anéis logarítmicos até ~420 km fecha a cena além dos tiles com a
mesma queda e airlight por distância; o far da câmera acompanha o
horizonte geométrico da altitude (a 10 km: horizonte a ~357 km
mergulhando ~3,2°; a 1 km: ~113 km e ~1,0°), voltando aos 46 km
clássicos no solo ou com o toggle desligado. Objetos distantes somem
de baixo para cima, como na vida real.

Oceano revisitado (A/B de 27/12): fosco de verdade — roughness
0,45, metalness 0, envMapIntensity 0,2, opacity 0,42 deixando a
textura de satélite dos tiles ser a água perto da costa e só o glint
do Sol espalhado pela ondulação; plano segmentado 96×96 p/ curvar e
acompanhando a câmera com snap no período da textura. Lagos mantêm
o material clássico.

Ótica da precipitação como função angular (domo de 1,2 km ao redor
da câmera, cor por ângulo p/ o ponto antissolar/Sol, sem
raymarching): arco primário 40,6–42,4° (violeta dentro, vermelho
fora, franjas supranumerárias), secundário 50,4–53,6° invertido e
~1/3 da força, banda escura de Alexandre entre eles; de altitude
olhando para baixo o círculo fecha inteiro. Glória em anéis ao
redor da sombra da aeronave na nuvem/chuva abaixo, fogbow branco e
largo (~40°±5°) na névoa, halo de cristal de gelo de 22° (borda
interna vermelha) e 46° fraco no cirrus. Intensidade pela
meteorologia do observador e pelas células existentes: arco exige
chuva na direção antissolar (células do campo de nuvens ponderadas
por alinhamento/distância, ou precipitação geral) + Sol atrás e
baixo o bastante; glória exige nuvem abaixo; dentro da nuvem nada
aparece. Gotas individuais continuam só perto da aeronave.

Toggles nas Opções, ligados por padrão: "Curvatura real do
horizonte" (com distância/dip atuais; desligado = plano clássico
p/ A/B na mesma cena/altitude) e "Ótica da precipitação" (com
intensidades vigentes). Correção incluída: o toggle de prédios OSM
da etapa 7 estava com o JSX quebrado (label/hint órfãos após o
toggle de satélites) — recolocado no lugar.

Módulo puro novo horizonOptics.ts (queda, horizonte/dip, faixas e
cores dos arcos, banda, intensidades, chuva direcional) com testes
node:test novos (horizonOptics.test.ts, 9 casos) validados
isoladamente: marcos d²/2R, dip/distância por altitude, cores
invertidas do secundário, condições reais de cada fenômeno. App
não executado localmente.

## v2.11.0 — 2026-12-31 · `c88ff90`

Etapa 7: céu vivo (relógio astronômico, Lua física e satélites reais)

Frente 2, fases 2+3+4. Uma fonte de verdade p/ o céu: data/hora UTC da
simulação (relógio único — mudar a hora nas Opções muda a data junto ao
cruzar a meia-noite, fase da Lua e passes de satélite acompanham) +
posição do observador (aeronave própria, ADS-B acompanhado ou torre, a
mesma âncora da meteorologia da etapa 4). Sol, Lua, planetas e estrelas
ancoram no observador, não mais no aeroporto: voar p/ leste/oeste muda
o céu. Módulo puro novo astro.ts (Meeus/NOAA baixa precisão): Sol a
~0,01°, Lua a ~0,3° com paralaxe topocêntrica (até ~1°), refração de
Bennett só no disco.

Lua física no lugar do disco cheio fictício oposto ao Sol: posição
calculada, fase e terminador desenhados pela geometria Sol–Terra–Lua
(semicírculo do limbo + semielipse do terminador, sprite girado p/ o
limbo claro apontar p/ o Sol — crescente no hemisfério sul deita ao
contrário do norte), earthshine no lado escuro, luar por fase×altura
(quarto ilumina bem menos que cheia), visível pálida de dia, extinção
da etapa 4 avermelhando/esmaecendo a Lua baixa. Eclipses fora de escopo.

Satélites reais: TLE públicos do CelesTrak (grupos visual+stations,
gratuito sem chave) via rota própria /api/satellites com cache no
servidor de 3 h (padrão /api/weather e /api/buildings; falha = cache
velho ou lista vazia, sim continua igual). Curadoria de ~140 objetos
brilhantes de órbita baixa/média (ISS, estação chinesa, Hubble primeiro;
módulos acoplados deduplicados). Propagação Kepler+J2 secular+arrasto
médio em código próprio puro (satellites.ts), SEM dependência nova:
com TLE fresco, poucos km nas primeiras horas (SGP4 completo ficaria em
~1 km; na tela é fração de grau — passe e entrada na sombra na hora
certa). Propagação a 2 Hz de tempo simulado com interpolação por
quadro. Visibilidade calculada: acima do horizonte do observador (com
depressão pela altitude), iluminado pelo Sol (some na sombra cilíndrica
da Terra com penumbra, no meio do passe), magnitude por distância/fase,
extinção atmosférica do caminho, crepúsculo revela os brilhantes
primeiro. Busca preguiçosa só à noite/crepúsculo.

Toggles nas Opções, ligados por padrão: "Céu vivo (relógio astronômico
+ Lua física)" (com fase/% iluminada atuais) e "Satélites reais
(CelesTrak)" (com visíveis agora). Desligar os dois volta ao céu
clássico exato (aeroporto + Lua cheia fictícia, sem busca) p/ A/B de FPS.

Testes puros node:test novos (astro.test.ts + satellites.test.ts, 16
casos) validados isoladamente: declinação do Sol nos solstícios/
equinócios de 2026 (±23,438°/~0,000°), fase em cheia/nova conhecidas e
nos eclipses de 08/04/2024 (elongação 0,15°) e 14/03/2025, órbita da
ISS de TLE real de 30/12/2026 (412–421 km, período 92,9 min, 7,65 km/s,
~40% da órbita em sombra, passe sobre o Rio mag −2,5). App não
executado localmente.

## v2.10.0 — 2026-12-31 · `36c5631`

Etapa 6: prédios próprios destrutíveis do OpenStreetMap (Frente 4, item 1)

Pegadas reais do OSM (Overpass, gratuito e sem chave) extrudadas no
motor ao redor da aeronave em voo baixo: em altitude a malha some
(histerese 1.050/1.400 m AGL) e o satélite basta; descendo, volta.
Busca por célula geográfica de ~1,2 km via rota própria
/api/buildings (padrão /api/weather: proxy + cache no servidor de 6 h
por célula, reutilizado entre jogadores/visitas; sem rede/sem dados =
célula vazia e o sim continua igual). Altura da tag height/
building:levels quando houver; senão estimativa por tipo/área com
variação determinística por id (mesma altura/cor/HP em todo cliente).
Spawn por proximidade com LOD (raio 1,6/2,4/3,2 km e teto de
260/480/760 ativos por qualidade, torre longe ganha de casinha longe,
sticky p/ não reconstruir à toa), UMA malha mesclada indexada (1 draw
call + sombra do Sol), fachada procedural por shader (janelas em
grade métrica, parede determinística, teto escuro, janelas acesas à
noite com o mesmo dark das luzes da cidade). Área do aeroporto fica
de fora (terminal/torre procedurais já existem) e modo procedural
não muda.

Cada prédio é Damageable comum com saúde pela massa: cápsulas de
colisão da pegada (etapa 5, novo VolumePart "building") p/ projétil
e colisão da aeronave acertarem a seção real, caixa envolvente p/
explosão. Íntegro -> avariado (fachada enegrece, fumaça) -> colapsado
(entulho no lugar, fogo, chamuscado); recuperação em 150 s no relógio
de recuperação (pausa em guerra), como crateras de pista. Dano local
agregado vira evento no multiplayer (alvo osm-<id> no /api/sync,
broadcast; histórico recente é replay p/ quem entra depois, dano de
prédio ainda não spawnado aplica no spawn) — todos veem o mesmo
entulho. Rejeição barata por esfera nas colisões com estruturas p/ o
loop não custar trig por prédio.

Toggle nas Opções "Prédios destrutíveis (OSM)" ligado por padrão (com
contagem de ativos); desligado = mundo atual exato, sem fetch/malha/
Damageables (A/B de FPS). Módulo puro osmBuildings.ts (parse, altura,
HP, estados, células, LOD, cápsulas) com testes node:test (10 casos)
validados isoladamente, incluindo parse de resposta real do Overpass
(Rio, 20 ways). App não executado localmente.

## v2.9.0 — 2026-12-31 · `1f19419`

Etapa 5: colisão pela geometria (volumes por peça)

Novo módulo puro collisionVolumes.ts: cada aeronave vira cápsulas por
peça (fuselagem afunilada, canopy, três longarinas por semiasa,
estabilizador E/D, deriva(s), nacelas/motor, hélice/rotor), dimensões
da ficha e das posições reais do modelo procedural (jogador: corrigidas
pela geometria medida da malha). Esfera envolvente vira só o filtro
barato (broad phase com margem do passo); perto, fase fina cápsula×
cápsula varrida no passo (sem tunelamento em fechamento rápido)
devolve ponto, normal, profundidade e par de peças reais.

Resposta no ponto de contato: separação posicional e impulso/torque
repartidos pela massa (NPC do circuito é empurrado; remoto/ADS-B têm a
verdade fora, quem separa é o jogador), dano pela velocidade normal
NO PONTO nas faixas clássicas (leve <~29 km/h de fechamento sem perder
peça; moderado perde a peça que encostou; forte despedaça), raspão
tangencial com atrito, faísca e dano progressivo dos dois lados.
Asa sobre asa com folga vertical passa livre — estacionar no pátio e
formação sem colisão fantasma. Vale jogador×NPC, jogador×multiplayer,
jogador×ADS-B (helicóptero com volumes próprios) e NPC×NPC. Em paz há
separação física/empurrão sem dano nem perda de peça; em guerra o dano
vale. Prédios/estruturas seguem no desfecho clássico (Frente 4 troca a
caixa por volumes do mesmo sistema).

Fundação da Frente 7 já ligada nas armas: projétil testa segmento×
volumes no DamageRegistry e acerta a peça real (passar entre as asas
não acerta; tiro no leme acerta o leme), peça guardada em lastHitPart/
onHit p/ o dano localizado. Toggle nas Opções 'Colisão pela geometria'
ligado por padrão; desligado volta à esfera clássica exata (A/B FPS).
Testes puros node:test (collisionVolumes.test.ts, 10 casos) validados
isoladamente; buildInfo.test.ts não trava mais a versão atual.
App não executado localmente.

## v2.8.0 — 2026-12-30 · `b38feb5`

Etapa 4: atmosfera física (fundação) + meteorologia do observador

Novo módulo puro atmosphere.ts: densidade por altitude ancorada em
T/P reais, extinção observador->objeto integrando Rayleigh/Mie/ozônio
(turbidez de visibilidade/umidade/precipitação), cor do Sol calculada
por massa de ar (LUT por elevação), céu/airlight por espalhamento
simples e transmitância de astros.

Aplicado: disco/cor do Sol e luz direcional calculados, gradiente do
domo e luz ambiente coerentes, fog vira airlight (cor e densidade da
extinção, afinando com a densidade na altitude do observador),
zênite escurece em altitude, Lua/estrelas/planetas esmaecem perto do
horizonte, luzes e rótulos de aeronaves ADS-B/multiplayer/NPC
multiplicados pela transmitância do caminho.

Meteorologia seguindo o observador (aeronave própria, ADS-B
acompanhada ou torre): verifica a cada 45 s, busca após ~20 km ou
~10 min, cache por célula geográfica, interpolação suave entre
leituras, fallback p/ leitura atual/preset; aeroporto segue à parte
p/ QNH/pista.

Toggle 'Atmosfera física' nas Opções, ligado por padrão; desligado
volta exatamente ao céu/fog clássicos (A/B de FPS). Testes puros
node:test do modelo (9 casos) validados isoladamente; app não
executado localmente.

## v2.7.0 — 2026-12-30 · `a4caf7f`

Etapa 3: exaustão dinâmica calculada e condensação pelo ponto de orvalho (Frente 3, itens 1–2)

Exaustão: temperatura de saída por classe de turbina/regime (marcha
lenta/militar/pós-combustão), pluma esfriando ao misturar com o ar
ambiente real (temperatura/umidade/pressão no nível do voo) e refração
pelo contraste de densidade pluma×ambiente — dia frio contrasta mais,
altitude enfraquece, motor desligado some; poucos parâmetros por quadro
alimentam o mesmo passe de heat haze (pico perto do bocal, decaimento e
velocidade da tremulação calculados).

Condensação unificada pelo ponto de orvalho: a queda de pressão por
G/alfa/Mach esfria o ar local e só condensa se cruzar o orvalho da
meteorologia real — cone de Mach 1, fitas de ponta de asa e névoa nova
sobre a asa/fuselagem em curva forte; dia seco não aparece nada, nem a 7G.

Matemática em módulos puros novos (condensation.ts, exhaust.ts) com
testes node:test (effectsPhysics.test.ts). Toggle nas Opções
'Efeitos calculados (exaustão + condensação)', ligado por padrão;
desligado volta às constantes atuais p/ A/B de FPS.

## v2.6.0 — 2026-12-30 · `45b648b`

trem por perna + contato pela pose real + apoio em qualquer atitude (Frente 1 itens 1-3, etapa 2 de 30/12/2026). Cada perna (bequilha/principais) com posicao/trava/saude proprios: comando move as tres, perna danificada desce sem travar, emperra ou colapsa sob peso sustentado; ponto de contato so da perna baixada E travada (fim da roda invisivel); tres verdes no painel (ESQ/BEQ/DIR) com aviso de trem nao travado; dano as pernas por combate, pouso duro, carga lateral, cratera e peca arrancada. Pontos de contato ao redor de toda a geometria (barriga, laterais, dorso, canopy, deriva, pontas de asa/estabilizador), cada peca com resistencia propria (canopy/deriva cedem, fuselagem aguenta): sem bequilha embica e arrasta com faisca/dano progressivo, sem um principal tomba ate a ponta da asa e guina p/ o arrasto, pouso de dorso apoia em canopy/deriva/dorso - tudo emergindo dos torques, sem roteiro; explosao segue so no catastrofico velocidade x combustivel. Visual procedural e articulacoes GLB por perna (canais gearNose/gearLeft/gearRight, antigos seguem o canal geral). Toggle nas Opcoes 'Trem por perna + apoio em qualquer atitude' nasce LIGADO na teste; desligado volta ao classico exato (gearPos unico). Testes puros novos em gearLegs.test.ts (maquina de estados, selecao de contatos, embicar/tombar/dorso). Producao/main intocada.

## v2.5.0 — 2026-12-30 · `1f33c86`

Inspector calibracao por poses (SIMPLES|CLASSICO) - etapa 1 das frentes de 30/12/2026

## v2.4.1 — 2026-12-29 · `92b48cf`

luz de pouso/taxi apaga com o trem recolhido

## v2.4.0 — 2026-12-29 · `c353973`

clique no objeto no cenario 3D do Inspector abre direto as opcoes dele no painel (luz abre o quadrinho daquela luz, olho abre a camera do cockpit, exaustao abre o ponto, peca abre a articulacao correspondente expandida ou seleciona o no na hierarquia; anel ambar pulsante + destaque no painel + rolagem ate o quadrinho; clique sem arrastar seleciona, arrastar continua orbitando). Producao intocada.

## v2.3.5 — 2026-12-29 · `e6b0f38`

domo cinza nao volta acima do teto das nuvens (setEnvironment recalcula a cada ~3s e restaurava opacidade/sol/exposicao/lua/glow de embaixo das nuvens; agora reaplica o fator acima-do-teto e invalida o cache p/ o update conferir; overcast por baixo intacto). Producao intocada.

## v2.3.4 — 2026-12-29 · `1b003fd`

tamanho da lente por luz no Inspector (slider TAMANHO DA LENTE 10-400%, padrao 100% = bolinha atual; previa em tempo real, TESTAR LUZES e voo; persiste em manifesto/config/catalogo com clamp/aviso, antigo sem lensSize = 100%). Producao intocada.

## v2.3.3 — 2026-12-29 · `7056a2d`

TODAS as combos com filtro ao digitar (FilterableSelect) - Inspector (no p/ luz/exaustao, tipo e modo da luz), AnimationLab (objeto/no, comando, canal do curso), catalogo (aeronave, orientacao, painel), tipo de nuvem e voz do radio; digitou gear, so aparece quem contem gear em qualquer parte do nome, sem diferenciar maiusculas/acentos; setas/Enter/Esc, selecao atual preservada. Producao intocada.

## v2.3.2 — 2026-12-29 · `7988300`

luz vinculada a no volta a direcao configurada (referencia = pose de repouso, delta no referencial da aeronave, feixe segue o ponto no voo); luz OMNI/DIRECIONAL com direcao e foco (cone) por luz; FONTE INVISIVEL (so efeito, marcador discreto no Inspector); faixa de atuacao no curso por elemento (keyframes 0-40/40-75/75-100) com previa arrastando o curso. Padroes antigos preservados, producao intocada.

## sem versão — 2026-12-29 · `93f86ef`

Merge fisica-formato (v2.3.1) na teste

Fisica pelo formato com chave nas Opcoes, dois elementos de trem no mesmo no independentes, rotulos X/Y/Z discretos e teto das nuvens com ceu azul/mar de algodao, sobre o lote v2.2.0. APP_VERSION 2.3.1. Producao/main intocada.

## v2.3.1 — 2026-12-29 · `892c1fd`

dois elementos de trem no mesmo no independentes (cadeias de pivo compostas, editar um nao estraga o outro), rotulos X/Y/Z discretos nos eixos da grid do Inspector, teto das nuvens (acima dele ceu azul abre, mar de algodao com relevo, sem nevoa/chuva de tempestade em altitude)

## v2.3.0 — 2026-12-28 · `97fdeb4`

fisica pelo formato: geometria da malha (GLB/procedural) vira CG, centro de sustentacao, empenagem, inercia e linha de empuxo; eixos do vento corretos e planeio sem motor no alfa otimo; chave nas Opcoes p/ comparar com a ficha (branch de experimento, teste/main intocadas)

## v2.2.0 — 2026-12-28 · `07a9135`

lote: stall/trim/gravidade, camera cockpit e offset de no no Inspector, clima presets+manual, nuvens brancas/ceu anil, boom duplo e som coerente/otimizado, QNH, fita Vs/Vr/Vne, T tags L luz cockpit Enter chat, tags tamanho constante, flyby simetrico, trajeto por altitude

## v2.1.0 — 2026-12-28 · `d86fd6d`

Hangar: versao semantica v2.1.0 ao lado do nome, mantendo hash curto do commit + branch para conferencia

## sem versão — 2026-12-28 · `679fa8d`

Hangar: versao publicada ao lado do nome (hash curto do commit + branch, via variaveis da Vercel no build; v.dev local)

## sem versão — 2026-12-28 · `722514d`

Inspector: previa das luzes em tempo real (ligada/HDR/halo/intensidade, sem luz do modelo por cima) e luz/exaustao presa a no acompanha o no no Inspector e no voo

## sem versão — 2026-12-28 · `37d3c51`

Inspector LLM: filtro trata entidades numericas (&#x20;), barra de continuacao de linha e aspas duplamente escapadas; JSON limpo intacto e limpo entregue formatado

## sem versão — 2026-12-28 · `fa13569`

Luz por ponto (HDR/halo/liga-desliga), stall corrigido, fisica realista com turbina/guinada, consumo arcade x realista, Mach no HUD

## sem versão — 2026-12-28 · `3ff2fc4`

Inspector LLM: filtro de limpeza na importacao (markdown/aspas curvas/BOM/mojibake/comentarios/virgula final) e JSON limpo substituindo o texto colado

## sem versão — 2026-12-28 · `5885115`

Inspector: intensidade por luz (slider+%, 0-300%, previa no TESTAR LUZES, multiplica brilho global) e barrinha de botoes arrastavel (drag-to-scroll sem quebrar clique)

## sem versão — 2026-12-28 · `040bb9c`

Itens 1-16: Inspector rotacao/divisoria/LLM/lista/cache, despedaçar+combustivel, guerra sem recuperacao, ceu real/nuvens/stratus, manobrabilidade/G/guinada, teto 65k, luzes GLB+brilho, W/S/A/D cabine, torre ADS-B vozes rate 2.0

## sem versão — 2026-12-28 · `4e72615`

Inspector: excluir UMA versao do catalogo (lixeira por versao, ativa com outras bloqueia, unica sem apagar parametros)

## sem versão — 2026-12-28 · `5d85eb1`

Inspector: TESTAR LUZES e TESTAR EXAUSTAO no display (pisca no ritmo, feixe, chama/heat haze/rastro com potencia)

## sem versão — 2026-12-28 · `7db332a`

Inspector MATERIAIS: roughness/metalness/alpha por material, previa imediata, manifesto e voo

## sem versão — 2026-12-28 · `2e7627f`

Inspector: direcao do feixe pouso/taxi (guinada/inclinacao, setinha) + seletor de no do GLB com busca

## sem versão — 2026-12-28 · `f5d3484`

FBW limitador de G: puxar tudo atinge ~9G em velocidade adequada e segura no limite sem enfiar no estol

## sem versão — 2026-12-28 · `ee4d4e6`

Crateras da pista se recompoem em 150s (prazo dos predios); fora da pista ficam

## sem versão — 2026-12-28 · `82058d6`

Calibragem FBW + dano compativel: rate-command (centralizou para de girar), autoridade/arrasto p/ velocidade de caca, estol recuperavel, cratera nao explode, explosao grande com destrocos

## sem versão — 2026-12-28 · `c945dd9`

Dano realista: impacto classificado (leve/moderado quebra peca/forte despedaça sem explodir/catastrofico explode), peca desprendida cai independente com perda aerodinamica, overspeed arranca peca, agua sem explosao com splash e afundamento, sons de impacto/quebra/splash

## sem versão — 2026-12-28 · `b342e8c`

Painel comeca oculto (desktop e mobile) + opcao de ligar/desligar ATC ao vivo de torre real nas Opcoes (padrao desligado, sem chamadas/audio/UI do servico externo)

## sem versão — 2026-12-28 · `c6cc841`

Freio aerodinamico no N (chaff vai p/ X, flares Z), help conferido com o mapa real de teclas, botao PTT grande nos controles mobile de voo ligado ao radio de voz

## sem versão — 2026-12-28 · `72d4442`

Modelo de voo por pontos aerodinamicos + solo por contato + colisao entre aeronaves; heat haze visivel/rapido, poeira presente e suspensa, rolagem por superficie com timbre de pneu, taxi suave, freio forte/progressivo (;), guerra no *, menu na contrabarra, audio sem cortes

## sem versão — 2026-12-28 · `7f7d777`

Inspector: painel reorganizado - barrinha fina de acoes, medida real expansivel, rolagem larga e alta

## sem versão — 2026-12-28 · `c96dde8`

Inspector: no sintetico __afterburner nao invalida mais o salvamento; pontos livres de exaustao/luz validos

## sem versão — 2026-12-28 · `ebd6319`

Audio: som de rolagem do pneu no solo diferente por pavimento (asfalto liso com juntas x terra/areia grave e irregular)

## sem versão — 2026-12-28 · `292c057`

Efeitos: heat haze bem sutil atras da turbina (zero na saida, pico discreto), pontos de exaustao configuraveis no Inspector, vapor de pneu so no toque do pouso, chirp agudo do pneu

## sem versão — 2026-12-28 · `c4a2fb2`

Inspector: aeronave pousada na grid, botão pousar no plano, escala por medida real; hangar com órbita e zoom

## sem versão — 2026-12-28 · `b8025d7`

Inspector: qualquer alteração (descrição, parâmetros, nome, articulações, luzes, orientação) habilita e salva no catálogo

## sem versão — 2026-12-28 · `a9b7086`

Inspector: salvar só luzes/config no catálogo reusando GLB ativo (sem reimportar)

## sem versão — 2026-12-28 · `15e7770`

Efeitos e controles: heat haze, rastro de exaustão, poeira, vapor de pneu, solo sólido, mouse direito/zero, cabeça A/D, hangar com custom-*

## sem versão — 2026-12-28 · `b12596b`

Inspector: config em arquivo, GLB do banco, pontos de luz, aeronave nova custom-* e exclusão do catálogo

## sem versão — 2026-12-27 · `809390a`

Costa: praia com elevação > 0 nunca afunda (oceano exige amostra <= 0 além da máscara); fundo começa em -6 m; shaders próprios compatíveis com LogarithmicDepthBuffer

## sem versão — 2026-12-27 · `a41dcfa`

Noite: remove o brilho emissivo do Black Marble no terreno (acendia tudo); ficam só pontos de luz nas cidades, menores e fora de encostas

## sem versão — 2026-12-27 · `6d63b7b`

Noite: luzes reais do NASA Black Marble (VIIRS) como brilho emissivo nos tiles de satélite + pontos de luz procedurais nas cidades, acendendo conforme o escuro

## sem versão — 2026-12-27 · `d1c2daa`

Costa: máscara de oceano por conectividade, terra nunca abaixo de +1,5 m, rampa da plataforma (-3 a -40 m em 500 m) e oceano em +0,3 m sem polygonOffset

## sem versão — 2026-12-27 · `28d5734`

FX: move destroços (dropWreck/cancelWreck/smokeColumn) de ParticleLayer para FX; corrige 40 erros de TypeScript que quebravam o build

## sem versão — 2026-12-24 · `9445f05`

Merge pull request #1 from ACKnology/fix/terrain-water-z-fighting

Fix coastal terrain and ocean Z-fighting

## sem versão — 2026-12-24 · `b15e807`

Clarify shallow bathymetry visual fallback

## sem versão — 2026-12-24 · `42067d8`

Align ocean surface with mean sea level

## sem versão — 2026-12-24 · `dfba6f3`

Separate visual seabed from physical terrain height

## sem versão — 2026-12-23 · `98ce5ec`

Declarar guerra na tecla W: paz por padrao (SAMs nao rastreiam/disparam), W alterna guerra/cessar-fogo, WASD fora do voo (setas voam, Q/E leme), indicador PAZ/GUERRA clicavel no HUD

## sem versão — 2026-12-23 · `593fa4d`

ADS-B: sequencia sintetica assume no toque e em vizinhos; GLB do catalogo no trafego proximo

## sem versão — 2026-12-23 · `257c1f9`

Luzes externas clicaveis no painel (NAV/BEACON/STROBE/POUSO) sincronizadas com teclas 5-8; nos de luz do GLB obedecem aos interruptores

## sem versão — 2026-12-23 · `43ea6e9`

Near/Far dinamico: near limitado pela distancia camera-aeronave (nao clipa o aviao na chase/orbit)

## sem versão — 2026-12-23 · `060540e`

ADS-B: confina taxi sintético à área do aeroporto; fora dela, remove

## sem versão — 2026-12-23 · `2d8fb7c`

ADS-B: corrige rollout que nunca freava; sai da pista, taxia ao pátio e estaciona

## sem versão — 2026-12-23 · `5aaacd7`

Partida/corte do motor (F2 ou Ç) com spool de RPM, sem empuxo desligado, hélice e som acompanhando

## sem versão — 2026-12-23 · `e68cb02`

Destroços em chamas caindo com rastro longo de fumaça e explosão grande no solo (jogador, IA, ADS-B, remoto, drone)

## sem versão — 2026-12-23 · `3f48568`

Condensação em linha nas pontas das asas (sem bolotinhas) e efeito visual de G positivo/negativo

## sem versão — 2026-12-23 · `433e7e7`

Vozes exclusivas (sintetização ligada/TTS desligado por padrão, sem fallback duplicado) e graça contra mísseis na decolagem (25s e 150m AGL)

## sem versão — 2026-12-23 · `a8aa29d`

HUD: quadro placar/dano recolhível para faixinha com callsign, placar e integridade

## sem versão — 2026-12-23 · `e03cb8e`

HUD: splash de aeronave perdida com delay de 3s e fundo semitransparente, placar/dano arrastável pela alça, quadro ADS-B arrastável e recolhível

## sem versão — 2026-12-23 · `8165459`

Quadro de placar/dano arrastável pela alça, posição salva no navegador

## sem versão — 2026-12-23 · `f7ca654`

Splash de aeronave perdida: delay de 3s para ver a explosão e fundo semitransparente

## sem versão — 2026-12-23 · `7872fbf`

Alto G ate o limite (FBW), buffet sonoro de curva fechada, chirp de pneu mais presente e canhao poderoso (A-10 rosnado GAU-8)

## sem versão — 2026-12-23 · `96fe7b8`

Pistas procedurais nos aeroportos vizinhos (até 90 km) com platô achatado no nível real, para pousar neles também

## sem versão — 2026-12-23 · `c93e8cb`

ADS-B: continuação sintética de pouso quando o feed some na aproximação

Sem fix há 8s descendo baixo e rápido: completa a aproximação alinhando
ao eixo da pista, flare, toca, desacelera até táxi, curva para o lado
do pátio, estaciona ~25s e só então some. Fix real voltando retoma live.

## sem versão — 2026-12-23 · `f98d408`

ADS-B suave (extrapola idade da posição, transições macias, poll 3s) e near curto no cockpit

## sem versão — 2026-12-22 · `8707649`

Spawn: não nascer sobre prédios, estruturas ou outras aeronaves

## sem versão — 2026-12-22 · `80a411b`

Branch de testes: preview fixo em sbvs-teste.vercel.app

## sem versão — 2026-12-22 · `a4d26d4`

Remove o toggle LogarithmicDepthBuffer das opções de voo (fica só no hangar)

## sem versão — 2026-12-22 · `d0e1e61`

Hangar: toggle do LogarithmicDepthBuffer antes de iniciar o voo

## sem versão — 2026-12-22 · `31377ab`

Opções de voo: toggles anti-flickering da água

- PolygonOffset na água (liga/desliga em tempo real)
- Near/Far dinâmico da câmera conforme altitude
- LogarithmicDepthBuffer (vale ao reiniciar o voo)
- slider do nível do oceano -100 a +100 m iniciando em 0,9

## sem versão — 2026-12-22 · `6142767`

Nível do oceano inicia em 0,9 m (valor original)

## sem versão — 2026-12-22 · `b3ae04b`

Amplia o range do nível do oceano para -100 a +100 m

## sem versão — 2026-12-22 · `bc2be9c`

Amplia o range do nível do oceano para -5 a +5 m

## sem versão — 2026-12-22 · `7d23d16`

Adiciona ajuste do nível do oceano nas opções de voo

- slider Nível do Oceano (-2 a +3 m, passo 0,1) no painel de opções durante o voo
- valor aplicado ao plano do mar em tempo real e persistido nas opções
- permite achar o ponto entre alagamento e flickering pilotando

## sem versão — 2026-12-22 · `e6b8a2c`

Corrige flickering (z-fighting) da água com os tiles do mapa

- polygonOffset no material da água (mesmo truque dos decks de pista)
- plano do mar de seaY+0.9 para seaY+1.6
- renderOrder=1 nos lagos procedurais

## sem versão — 2026-12-01 · `2a3597b`

PRD 03: upload e download em partes para contornar o limite de 4,5 MB das Functions da Vercel

- Novos endpoints: POST /:id/uploads (init), PUT /:id/uploads/:uploadId/files/:i/chunks/:n,
  POST /:id/uploads/:uploadId/complete (monta, confere sha256 e cria rascunho pelo createDraftVersion)
- Staging persistente no StorageDriver (uploads/<uploadId>/...), chaves geradas pelo servidor,
  expiração de 24 h com limpeza no init; token de administração em todas as chamadas
- Cliente usa partes automaticamente acima de 3,5 MB (concorrência 2, 3 tentativas, progresso)
- Arquivos do catálogo servidos em partes (?part=n) e com Range (206); getRange nos drivers
  (PostgreSQL lê só os blocos necessários); GLBAircraft baixa modelo e texturas em partes
- Multipart único mantido para uploads pequenos
- Testes: +9 em test-catalog (36); E2E scripts/e2e-catalog-chunked.mjs; docs PRD 03

## sem versão — 2026-12-01 · `ea30567`

Deploy: drizzle.config.ts lendo DATABASE_URL e vercel-build aplicando o schema

## sem versão — 2026-12-01 · `fa0ae84`

PRD 03: 503 quando o banco cai, documentação e destaque no README

## sem versão — 2026-11-30 · `9c7bc44`

Inspector: aba CATÁLOGO (salvar, testar, ativar, voltar à versão anterior)

## sem versão — 2026-11-30 · `772c445`

GLBAircraft: diagnóstico informa limite e quantidade de texturas reduzidas

## sem versão — 2026-11-30 · `f1445f8`

Hangar: miniatura e selo GLB, preview do modelo importado com demonstração das articulações e alternância Procedural/Importado persistida

## sem versão — 2026-11-30 · `6c8b3b2`

FlightEngine: usa o modelo importado só como visual (troca assíncrona), câmera de cabine/FOV do manifesto e pontos de armas/efeitos dos hardpoints

## sem versão — 2026-11-30 · `4722032`

AircraftFactory (PRD 03): GLBAircraft com cache, LOD, redução de texturas no mobile, articulações do laboratório e adaptador AircraftModel; fallback procedural com diagnóstico

## sem versão — 2026-11-30 · `ecffede`

Laboratório (PRD 02): flaps com deflexão negativa invertem o comando por padrão (antes o clamp zerava a deflexão); testes de integração manifesto → ArticulationEngine

## sem versão — 2026-11-30 · `8ab2701`

API do catálogo (PRD 03): upload multipart, validar, ativar, rollback, listagem e entrega de arquivos com cache/ETag; controle de acesso por AIRCRAFT_ADMIN_TOKEN

## sem versão — 2026-11-30 · `eb95611`

Catálogo GLB (PRD 03): validação de GLB, versionamento, serviço do catálogo e testes (node scripts/test-catalog.mjs)

## sem versão — 2026-11-30 · `7273099`

Catálogo GLB (PRD 03): schema do manifesto visual, tabelas aircraft_assets/aircraft_asset_versions e camada de armazenamento (PostgreSQL padrão, S3 opcional, fs só em dev)

## sem versão — 2026-11-26 · `c20dbe9`

README de portfólio com screenshots; documentação técnica movida para docs/

## sem versão — 2026-11-26 · `da9581a`

Multiplayer combat flight simulator (exported from Arena)
