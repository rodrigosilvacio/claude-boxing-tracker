# 🥊 Boxing Tracker

**Rastreamento de pose de dois lutadores, contagem experimental de tentativas de golpe por mão e dashboard de análise com laboratório de acurácia.**

Pipeline: **YOLO11 Pose** (keypoints) → **ByteTrack** (IDs dos lutadores) → **heurística de extensão do braço** (golpes) → **MP4 anotado + CSVs** → **dashboard Streamlit**.

> Inspirado no projeto [BoxingTracker-AI](https://github.com/srabon-d-costa/BoxingTracker-AI), de Srabon D Costa. Esta é uma **reimplementação independente**, em PT-BR: o repositório original não publica licença, então nenhum código, vídeo ou imagem dele foi copiado. Ideia, arquitetura e funcionalidades foram estudadas e reconstruídas aqui.

---

## Resumo executivo

| Pergunta | Resposta |
| :-- | :-- |
| O que faz? | Recebe um vídeo de luta, identifica dois lutadores e estima quantas **tentativas** de golpe cada um soltou, por mão, e quando. |
| Para quem? | Treinadores, atletas e analistas que querem medir volume de golpes e ritmo de luta sem anotar tudo à mão. |
| O que entrega? | Vídeo anotado com placar, CSV de eventos, gráficos por segundo e comparação esquerda x direita. |
| O que **não** faz? | Não detecta golpe conectado, não pontua luta, não classifica jab/direto/gancho/uppercut. |
| Nível de confiança | Heurística sobre pose pré-treinada. **Sem acurácia validada em lutas reais** até você rotular clipes no laboratório. |

## Como rodar

Requisitos: Python 3.11+ e internet na primeira execução (download dos pesos do YOLO, ~6 MB).

```bash
git clone https://github.com/rodrigosilvacio/claude-boxing-tracker.git
cd claude-boxing-tracker
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
streamlit run app.py
```

O dashboard abre com uma **demo sintética** já processada, sem precisar rodar o modelo.

### Analisar um vídeo pela linha de comando

```bash
python -m boxing_tracker.pipeline --source videos/luta.mp4 --output-dir outputs/local --show
```

Parâmetros principais:

| Parâmetro | Padrão | Efeito |
| :-- | :-- | :-- |
| `--imgsz` | 960 | Resolução da inferência de pose. 640 é mais rápido; 1280 ajuda com lutadores pequenos. |
| `--min-extension` | 0.34 | Avanço mínimo do punho além da guarda, em comprimentos de tronco. Menor conta mais (e erra mais). |
| `--model` | `yolo11n-pose.pt` | Troque por `yolo11s-pose.pt` ou `yolo11m-pose.pt` para mais precisão de pose (mais lento). |

Saídas em `--output-dir`:

```text
annotated.mp4   vídeo com esqueletos, IDs e placar
events.csv      time_seconds, boxer, tracker_id, hand
debug.csv       diagnóstico por quadro e por mão (avanço, extensão, velocidade, ângulo, confiança)
summary.csv     boxer, tracker_id, left, right, total
```

### Analisar pelo dashboard

Aba **Analisar vídeo** → envie um MP4 (até 150 MB e 60 s) → escolha resolução e limiar → **Analisar luta**. O resultado fica salvo em `runs/` e aparece na barra lateral.

Dica: clipes de 5 a 15 s, câmera estável, exatamente dois lutadores visíveis. Cortes de câmera, clinch e oclusão forte atrapalham o rastreamento.

## Como funciona

```mermaid
flowchart LR
    A[Vídeo MP4] --> B[YOLO11 Pose<br/>17 keypoints]
    B --> C[ByteTrack<br/>IDs por pessoa]
    C --> D[Registro de lutadores<br/>2 maiores corpos, recupera troca de ID]
    D --> E[Features do braço<br/>avanço do punho, ângulo do cotovelo, alcance]
    E --> F[Máquina de estados por mão<br/>guarda → extensão → recolhe]
    F --> G[MP4 anotado + CSVs]
    G --> H[Dashboard Streamlit]
```

1. **Pose:** o YOLO11 Pose devolve 17 pontos do corpo (padrão COCO) por pessoa.
2. **Rastreamento:** o ByteTrack mantém um ID por pessoa entre quadros. No início, os dois maiores corpos viram Lutador 1 (esquerda) e Lutador 2 (direita).
3. **Recuperação de ID:** se um lutador some por alguns quadros e surge um ID novo, adotamos o ID mais próximo da última posição dele. A direção do oponente é recalculada a cada quadro, então trocar de lado no ringue não inverte a contagem.
4. **Features:** para cada braço, medimos o quanto o punho está à frente do ombro (na direção do oponente), normalizado pelo tamanho do tronco, além do ângulo do cotovelo e do alcance.
5. **Contagem:** uma média móvel suaviza o sinal; uma "linha de guarda" adaptativa acompanha a posição de descanso. Um golpe é registrado quando o punho passa do limiar com velocidade mínima e braço estendido. O braço só rearma depois de recolher visivelmente, o que evita contar uma extensão duas vezes.

## Versão web (GitHub Pages)

A pasta [`docs/`](docs/) é uma versão **100% no navegador**, pronta para o GitHub Pages. Não precisa de servidor nem de Python.

| | Versão web (`docs/`) | Versão Python (`app.py`) |
| :-- | :-- | :-- |
| Hospedagem | GitHub Pages (estático, grátis) | Sua máquina ou Streamlit Cloud |
| Modelo de pose | EfficientDet-Lite0 (pessoas) + MediaPipe Pose (por recorte) | YOLO11 Pose + ByteTrack |
| Onde o vídeo é processado | No navegador de quem usa (o vídeo **não sai do computador**) | No servidor onde o app roda |
| Detector de golpes | Mesmo algoritmo, portado para JS e testado por paridade | Original |
| Replay | Marcações desenhadas sobre o vídeo + gravação WebM | MP4 anotado |

**Publicar:** Settings → Pages → *Build and deployment* → *Deploy from a branch* → escolha a branch e a pasta **`/docs`** → Save. Em 1 a 2 minutos o site fica em `https://<usuario>.github.io/claude-boxing-tracker/`.

**Modo câmera (treino de sombra):** botão *Abrir modo câmera*. A webcam mostra seu esqueleto ao vivo e conta socos de esquerda e direita, com som, socos por minuto, gráfico de ritmo e exportação da sessão em CSV. Funciona de frente para a câmera (o soco vai em direção à lente, medido pela profundidade 3D estimada pelo MediaPipe) ou de lado (perfil). A câmera exige HTTPS, que o GitHub Pages já fornece. As imagens não são gravadas nem enviadas. Atalho: `?camera` no fim do endereço abre direto o modo câmera.

**Giro do tronco:** no direto o ombro de trás avança e o da frente recua. O detector mede cada punho a partir do ponto mais recuado entre o próprio ombro e o meio dos ombros, e, quando as duas mãos disparam quase juntas, fica só com a que mais avançou. Isso evita contar o direto de direita como esquerda.

**Calibração (recomendado):** com uma única câmera a profundidade estimada fica achatada e varia com distância, lente e iluminação, então o limiar padrão pode perder socos. O botão *Calibrar* leva 20 s: 3 s de guarda parada, 5 socos de esquerda e 5 de direita. O app aprende a amplitude e a velocidade dos seus socos e define um limiar por mão, salvo apenas no seu navegador (localStorage). O gráfico *Sinal dos punhos* mostra cada mão e a linha tracejada que o soco precisa cruzar; o *Ajuste fino* (0,5× a 1,6×) desloca essa linha. *Baixar diagnóstico (CSV)* exporta só números quadro a quadro (extensão, velocidade, limiar, visibilidade), sem imagens, para ajustar o detector.

**Ao alterar arquivos em `docs/`:** rode `python scripts/bump_web_version.py` antes do commit. Ele coloca um número de versão em todos os imports, para o navegador não misturar HTML novo com JavaScript antigo em cache (um teste automático falha se você esquecer).

**Testar localmente:** `python -m http.server 8000 --directory docs` e abra `http://localhost:8000` (abrir o `index.html` direto do disco não funciona, porque módulos JS exigem HTTP).

Como funciona a detecção no navegador: o detector multi-pessoa nativo do MediaPipe perde corpos com frequência (nos testes achou 1 de 4 pessoas). Por isso a versão web usa duas etapas: um detector de pessoas encontra cada corpo, e a pose é estimada num recorte quadrado de cada um. Biblioteca (`docs/vendor/mediapipe`, Apache-2.0) e modelos (`docs/models`) são servidos pelo próprio site, sem CDN externa.

Desempenho: depende da placa de vídeo do usuário. Sem GPU fica lento (no ambiente de testes, sem GPU, ~1,3 s por quadro); com GPU, bem mais rápido. Para clipes longos, use 15 quadros/s.

## Estrutura do projeto

```text
app.py                       dashboard Streamlit (PT-BR)
boxing_tracker/
  detector.py                heurística de golpe (sem dependência de YOLO/OpenCV)
  pipeline.py                YOLO + ByteTrack + registro de lutadores + CLI
  overlay.py                 esqueletos, etiquetas e placar no vídeo
  analytics.py               leitura de resultados, série por segundo, precisão/recall/F1
  jobs.py                    validação de upload, pasta por execução, subprocesso com timeout
  media.py                   conversão H.264 para o navegador
  synthetic.py               gerador de lutas sintéticas (demo e testes)
scripts/make_demo.py         regenera outputs/demo (e docs/demo)
docs/                        versão web estática para GitHub Pages
outputs/demo/                demo sintética com gabarito (ground_truth.csv)
tests/                       24 testes Python (inclui paridade Python x JS) + testes JS do modo câmera
```

## Laboratório de acurácia: como medir de verdade

Sem gabarito, qualquer número de "acurácia" é chute. O fluxo é:

1. Assista ao clipe original e rotule **todos** os golpes reais, inclusive os que o modelo perdeu.
2. Monte um CSV `time_seconds,boxer,hand` (aceita `left/right` ou `esquerda/direita`).
3. Envie no laboratório e confirme que o clipe inteiro foi rotulado.
4. O app pareia detecção e rótulo 1 para 1 (mesmo lutador, mesma mão, tolerância padrão de 0,24 s) e calcula **precisão, recall e F1**, listando golpes perdidos e detecções extras.

A demo sintética já traz o gabarito para você ver o fluxo funcionando. Ela tem 100% porque é sintética: **não use esse número como referência para lutas reais.**

## Testes

```bash
python -m unittest discover -s tests -v
```

Cobrem geometria, contagem em lutas sintéticas, perda temporária de keypoint, braço dobrado, recuperação de ID, troca de lado, pareamento do gabarito, validação de upload (inclusive nome de arquivo malicioso), o pipeline de ponta a ponta com um YOLO falso e a **paridade** entre o detector Python e o JavaScript (mesmos golpes, mesmos diagnósticos, com ruído e perda de keypoints). Testes verdes **não** provam acurácia em vídeo real.

## Deploy (Streamlit Community Cloud)

1. Em [share.streamlit.io](https://share.streamlit.io), crie um app apontando para este repositório, arquivo `app.py`, Python 3.11.
2. Em **Secrets**, defina `BOXING_TRACKER_PUBLIC = "1"`. Isso isola os uploads por sessão do navegador.
3. `packages.txt` instala as bibliotecas de sistema do OpenCV; `requirements.txt` usa PyTorch CPU.

A inferência em CPU gratuita é lenta: use clipes curtos e resolução 640.

## Privacidade, LGPD e uso de imagem

- Vídeos de luta são **dados pessoais** (imagem de pessoas identificáveis). Só processe vídeos com autorização dos atletas.
- No modo local, os uploads ficam em `runs/` na sua máquina (ignorado pelo Git). Apague quando não precisar mais.
- No modo público, os uploads ficam no servidor enquanto a instância estiver ativa e são separados por sessão, o que **não** é garantia de segurança. Não envie vídeos sensíveis para a versão hospedada.
- O app não envia vídeos para serviços externos: a inferência roda onde o app está hospedado.

## Limitações e próximos passos

| Limitação | Próximo passo sugerido |
| :-- | :-- |
| Conta tentativas, não golpes conectados | Detectar contato luva/cabeça-tronco com distância entre keypoints do oponente |
| Sem tipo de golpe | Classificador leve (jab, direto, gancho, uppercut) sobre a trajetória do punho |
| Heurística sem validação real | Rotular 10 a 20 clipes no laboratório e calibrar `--min-extension` por precisão/recall |
| Pose 2D sofre com oclusão e cordas | Testar `yolo11m-pose`, múltiplas câmeras ou suavização temporal dos keypoints |
| Só arquivo, não ao vivo | Modo webcam/RTSP com o mesmo detector |
