# Amostras de som — fontes e licenças (verificadas em 02/01/2027)

Todas as amostras são **CC0 1.0 (domínio público)** do Freesound — uso
comercial permitido, sem atribuição obrigatória; a atribuição abaixo é
voluntária e registrada por transparência. Nenhuma amostra de site de
efeitos com termos duvidosos, nenhuma amostra gerada por IA de origem
incerta. Cada arquivo é um recorte curto (loop de 10–12 s com crossfade
de 2 s sem emenda, normalizado, mono 64 kbps) da gravação original.

Os arquivos `.mp3.b64.txt` são MP3 codificado em base64 (texto): o
conector de escrita no GitHub só transporta UTF-8, então o simulador
decodifica em runtime antes do `decodeAudioData`. Para ouvir um
arquivo fora do simulador: `base64 -d arquivo.mp3.b64.txt > arquivo.mp3`.

| Arquivo | Gravação original | Autor | Licença |
|---|---|---|---|
| engine/fighter-idle | Idle F-22 Jet Plane — freesound.org/people/qubodup/sounds/187734 | qubodup | CC0 1.0 |
| engine/fighter-military, fighter-ab, attack-military, airliner-military | Jet Turbine Noise (teste de turbina, vídeo de agência do governo dos EUA) — freesound.org/people/qubodup/sounds/205581 | qubodup | CC0 1.0 |
| engine/attack-idle, airliner-idle | G09-02 F-80 Jet Start and Fast Idle — freesound.org/people/craigsmith/sounds/437895 | craigsmith | CC0 1.0 |
| engine/turboprop-idle, turboprop-military | Airplane Turboprop (Outside Perspective) 2 — freesound.org/people/Saladsounds/sounds/828952 | Saladsounds | CC0 1.0 |
| engine/piston-idle, piston-military | Small plane (Cessna) engine start, idle, and takeoff — freesound.org/people/JLWSound/sounds/322321 | JLWSound | CC0 1.0 |
| env/wind | loop smooth muffled rushing air tone — freesound.org/people/kyles/sounds/454072 | kyles | CC0 1.0 |
| env/rain | Rain from Indoors - Perfect loop — freesound.org/people/samesamesame/sounds/242889 | samesamesame | CC0 1.0 |
| env/roll | over the bridge Highway drive interior — freesound.org/people/gecop/sounds/521767 | gecop | CC0 1.0 |
| env/chirp | Chrysler LHS tire squeal 03 — freesound.org/people/audible-edge/sounds/71738 | audible-edge | CC0 1.0 |

Perfis (fighter/attack/airliner/turboprop/piston) reusam algumas
gravações com processamento distinto (pitch, lowpass, grave) e timbre
procedural próprio por perfil — ver `src/sim/audioProfiles.ts`. Onde
não houve amostra livre boa (partida/corte do motor, granizo, reverso,
impacto, outras aeronaves), o sintetizado atual continua.
