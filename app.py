"""Boxing Tracker | Dashboard de análise de luta e validação manual.

    streamlit run app.py

As contagens são TENTATIVAS de golpe estimadas por heurística, não golpes conectados.
"""
from __future__ import annotations

from pathlib import Path
import hashlib
import os

import pandas as pd
import plotly.graph_objects as go
import streamlit as st

from boxing_tracker.analytics import HAND_PT, clean_labels, evaluate, load_result, per_second
from boxing_tracker.jobs import MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, create_run, list_runs, process_run
from boxing_tracker.media import browser_video, video_meta

ROOT = Path(__file__).resolve().parent
DEMO = ROOT / "outputs" / "demo"
LOCAL = ROOT / "outputs" / "local"
RUNS = ROOT / "runs"
CSV_FILES = ("events.csv", "debug.csv", "summary.csv")
COLOR = {1: "#3D9BFF", 2: "#FFBE28"}
HAND_COLOR = {"left": "#7CC6FF", "right": "#B3A4FF"}

# Em modo público, cada sessão do navegador só vê os próprios uploads.
PUBLIC_MODE = os.environ.get("BOXING_TRACKER_PUBLIC", "0").lower() in ("1", "true", "yes")

st.set_page_config(page_title="Boxing Tracker | Análise de luta", page_icon="🥊", layout="wide")
st.markdown("""
<style>
[data-testid='stAppViewContainer'] {background: radial-gradient(circle at 80% -10%, #14304f 0, #0b1424 30%, #070c16 70%);}
[data-testid='stSidebar'] {background: #0c1524; border-right: 1px solid #22324a;}
.block-container {max-width: 1480px; padding-top: 1.2rem;}
.hero {border: 1px solid #2c4362; border-radius: 18px; padding: 20px 26px; margin-bottom: 16px;
       background: linear-gradient(110deg, #13283f, #0b1729 60%, #101f31);}
.hero .tag {color: #74c2ff; font-size: .72rem; font-weight: 700; letter-spacing: .18em;}
.hero h1 {font-size: clamp(1.8rem, 3.6vw, 2.8rem); margin: 4px 0 6px; letter-spacing: -.04em; color: #f4f8ff;}
.hero h1 span {color: #3d9bff;}
.hero p {color: #a9bbd3; max-width: 760px; margin: 0;}
.kpi {border: 1px solid #283a54; border-radius: 16px; padding: 16px 18px; background: #101b2c; height: 118px;}
.kpi .l {font-size: .7rem; letter-spacing: .12em; text-transform: uppercase; color: #8ea4bf; font-weight: 700;}
.kpi .v {font-size: 2.5rem; font-weight: 800; line-height: 1.25;}
.kpi .f {font-size: .76rem; color: #8ea4bf;}
.card {border: 1px solid #283a54; border-radius: 16px; padding: 18px 22px; background: #111d2f; margin-bottom: 10px;}
.card .n {font-size: .85rem; font-weight: 700; letter-spacing: .08em;}
.card .t {font-size: 3.2rem; font-weight: 800; line-height: 1.05;}
.card .s {color: #a2b4cb; font-size: .9rem;}
.warn {border-left: 3px solid #e6b35d; background: #33281380; border-radius: 6px; padding: 10px 14px;
       color: #ead6ae; font-size: .86rem; margin: 10px 0 14px;}
.sec {font-weight: 700; font-size: 1.15rem; color: #eaf2fd; margin: 10px 0 8px;}
</style>""", unsafe_allow_html=True)


# ---------------------------------------------------------------- componentes

def section(title: str) -> None:
    st.markdown(f'<div class="sec">{title}</div>', unsafe_allow_html=True)


def kpi(label: str, value: str, foot: str, color: str = "#f4f8ff") -> None:
    st.markdown(f'<div class="kpi"><div class="l">{label}</div><div class="v" style="color:{color}">{value}'
                f'</div><div class="f">{foot}</div></div>', unsafe_allow_html=True)


def fighter_card(n: int, left: int, right: int) -> None:
    st.markdown(f'<div class="card" style="border-top:3px solid {COLOR[n]}">'
                f'<div class="n" style="color:{COLOR[n]}">LUTADOR {n} · TENTATIVAS DETECTADAS</div>'
                f'<div class="t" style="color:{COLOR[n]}">{left + right:02d}</div>'
                f'<div class="s">Esquerda <b style="color:#eef5ff">{left:02d}</b> &nbsp;·&nbsp; '
                f'Direita <b style="color:#eef5ff">{right:02d}</b></div></div>', unsafe_allow_html=True)


def styled(fig: go.Figure, height: int = 330) -> go.Figure:
    fig.update_layout(template="plotly_dark", height=height, margin=dict(l=16, r=12, t=24, b=16),
                      paper_bgcolor="rgba(0,0,0,0)", plot_bgcolor="rgba(0,0,0,0)",
                      font=dict(color="#c9d8e9", size=12), hoverlabel=dict(bgcolor="#172a41"),
                      legend=dict(orientation="h", y=1.02, x=0, yanchor="bottom"))
    fig.update_xaxes(gridcolor="#26364a", zeroline=False)
    fig.update_yaxes(gridcolor="#26364a", zeroline=False)
    return fig


def chart_activity(events: pd.DataFrame, duration: float) -> go.Figure:
    data = per_second(events, duration)
    fig = go.Figure()
    for n in (1, 2):
        d = data[data["boxer"] == n]
        fig.add_bar(x=d["second"], y=d["count"], name=f"Lutador {n}", marker_color=COLOR[n],
                    hovertemplate="Segundo %{x}<br>Detecções: %{y}<extra></extra>")
    fig.update_layout(barmode="group", bargap=0.25)
    fig.update_xaxes(title="Tempo de luta (janelas de 1 s)", dtick=1)
    fig.update_yaxes(title="Detecções", dtick=1, rangemode="tozero")
    return styled(fig)


def chart_hands(result) -> go.Figure:
    fig = go.Figure()
    for hand in ("left", "right"):
        values = [result.count(n, hand) for n in (1, 2)]
        fig.add_bar(x=["Lutador 1", "Lutador 2"], y=values, name=HAND_PT[hand], text=values,
                    textposition="auto", marker_color=HAND_COLOR[hand])
    fig.update_layout(barmode="group", bargap=0.35)
    fig.update_yaxes(title="Tentativas estimadas", rangemode="tozero")
    return styled(fig)


def chart_lanes(events: pd.DataFrame, duration: float) -> go.Figure:
    lanes = [(n, h, f"L{n} · {HAND_PT[h].upper()}") for n in (1, 2) for h in ("left", "right")]
    fig = go.Figure()
    for n, hand, name in lanes:
        d = events[(events["boxer"] == n) & (events["hand"] == hand)]
        fig.add_scatter(x=d["time_seconds"], y=[name] * len(d), mode="markers", name=name,
                        customdata=d["event_id"],
                        marker=dict(size=13, color=COLOR[n], symbol="circle" if hand == "left" else "diamond",
                                    line=dict(width=1.5, color="#0c1524")),
                        hovertemplate="%{customdata} · %{x:.2f}s<extra>" + name + "</extra>")
    fig.update_xaxes(title="Tempo (s)", range=[-0.3, max(1.0, duration + 0.3)])
    fig.update_yaxes(type="category", categoryorder="array", categoryarray=[l[2] for l in reversed(lanes)])
    return styled(fig, 340)


def find_video(folder: Path) -> Path | None:
    for name in ("annotated_web.mp4", "annotated.mp4"):
        if (folder / name).is_file():
            return folder / name
    return None


def play(video: Path | None, start: float = 0.0) -> None:
    if video is None:
        st.info("Esta análise não tem vídeo. Os gráficos continuam disponíveis.")
        return
    target, warning = browser_video(video)
    if warning:
        st.warning(warning)
    st.video(str(target), start_time=int(max(0.0, start)))


def datasets() -> dict[str, Path]:
    def complete(p: Path) -> bool:
        return all((p / f).is_file() for f in CSV_FILES)

    options: dict[str, Path] = {}
    if complete(DEMO):
        options["Demo sintética"] = DEMO
    if complete(LOCAL):
        options["Meus resultados locais"] = LOCAL
    if PUBLIC_MODE:
        for label, path in st.session_state.get("my_runs", []):
            if complete(path):
                options[label] = path
    else:
        for label, path in list_runs(RUNS):
            options[label] = path
    return options


# ---------------------------------------------------------------- página

options = datasets()
if not options:
    st.error("Nenhum resultado encontrado. Rode `python scripts/make_demo.py` para gerar a demo.")
    st.stop()
if "next_dataset" in st.session_state:
    st.session_state["dataset"] = st.session_state.pop("next_dataset")
if st.session_state.get("dataset") not in options:
    st.session_state["dataset"] = next(iter(options))

with st.sidebar:
    st.markdown("### 🥊 Boxing Tracker")
    st.caption("Visão computacional · análise de dois lutadores")
    st.divider()
    choice = st.selectbox("Análise", list(options), key="dataset")
    folder = options[choice]
    st.caption("YOLO11 Pose + ByteTrack + heurística de extensão do braço")
    st.markdown("**Status do projeto**")
    st.caption("✓ Rastreamento de dois lutadores\n\n✓ Tentativas de golpe por mão\n\n"
               "✓ Replay anotado e gráficos\n\n• Acurácia ainda não validada em lutas reais")
    st.divider()
    st.caption("Estimativas experimentais. Detectado ≠ golpe conectado.")

if msg := st.session_state.pop("flash_msg", None):
    st.success(msg)

st.markdown('<div class="hero"><div class="tag">VISÃO COMPUTACIONAL · ANALYTICS DE BOXE</div>'
            '<h1>BOXING <span>TRACKER</span></h1><p>Rastreamento de pose de dois lutadores, tentativas de golpe '
            'por mão, linha do tempo da luta e laboratório de acurácia, num único painel.</p></div>',
            unsafe_allow_html=True)

video = find_video(folder)
duration, fps = video_meta(video) if video else (0.0, 0.0)
try:
    result = load_result(folder, duration)
except (FileNotFoundError, ValueError, OSError) as exc:
    st.error(f"Não foi possível carregar esta análise: {exc}")
    st.stop()

c = st.columns(4)
with c[0]:
    kpi("Tentativas estimadas", str(result.total), "Não verificadas contra o vídeo")
with c[1]:
    kpi("Lutador 1", str(result.count(1)), "Canto azul · todas as mãos", COLOR[1])
with c[2]:
    kpi("Lutador 2", str(result.count(2)), "Canto amarelo · todas as mãos", COLOR[2])
with c[3]:
    kpi("Duração", f"{result.duration:.1f}s", f"{fps:.0f} FPS" if fps else "Análise importada")

tab_overview, tab_timeline, tab_lab, tab_upload = st.tabs(
    ["Visão geral", "Linha do tempo", "Laboratório de acurácia", "Analisar vídeo"])

with tab_overview:
    left, right = st.columns([1.55, 1], gap="large")
    with left:
        section("Replay da luta")
        play(video)
        if video is not None:
            web, _ = browser_video(video)
            st.download_button("Baixar MP4 anotado", web.read_bytes(), "boxing_tracker_replay.mp4", "video/mp4")
    with right:
        section("Comparação dos cantos")
        fighter_card(1, result.count(1, "left"), result.count(1, "right"))
        fighter_card(2, result.count(2, "left"), result.count(2, "right"))
        st.markdown('<div class="warn">Detectado não é o mesmo que conectado ou validado. Movimentos de guarda e '
                    'punhos sobrepostos podem gerar falsos positivos.</div>', unsafe_allow_html=True)
    a, b = st.columns([1.4, 1], gap="large")
    with a:
        section("Atividade por segundo")
        st.plotly_chart(chart_activity(result.events, result.duration), use_container_width=True,
                        config={"displayModeBar": False})
    with b:
        section("Esquerda x direita")
        st.plotly_chart(chart_hands(result), use_container_width=True, config={"displayModeBar": False})

with tab_timeline:
    section("Sequência de detecções")
    st.caption("Cada ponto é uma tentativa reportada pelo algoritmo. Revise eventos muito próximos antes de aceitá-los.")
    st.plotly_chart(chart_lanes(result.events, result.duration), use_container_width=True,
                    config={"displayModeBar": False})
    who = st.selectbox("Filtrar", ["Ambos", "Lutador 1", "Lutador 2"])
    shown = result.events if who == "Ambos" else result.events[result.events["boxer"] == int(who[-1])]
    st.dataframe(shown, hide_index=True, use_container_width=True,
                 column_config={"confidence": st.column_config.NumberColumn("Confiança do punho", format="%.2f")})
    st.download_button("Baixar eventos (CSV)", result.events.to_csv(index=False).encode(), "eventos.csv", "text/csv")
    low = int((result.events["confidence"].isna() | (result.events["confidence"] < 0.65)).sum())
    st.info(f"{low} de {len(result.events)} eventos têm confiança do punho abaixo de 0,65. "
            "É um alerta para revisão, não prova de erro.")

with tab_lab:
    key = hashlib.sha256(str(folder.resolve()).encode()).hexdigest()[:10]
    section("Validação manual de acurácia")
    st.markdown('<div class="warn">Não dá para medir acurácia só com a saída do modelo. Rotule TODOS os golpes reais '
                'do clipe e depois compare os tempos com as detecções.</div>', unsafe_allow_html=True)
    r1, r2 = st.columns([1.25, 1], gap="large")
    with r1:
        st.markdown("**1. Revise as detecções**")
        review = result.events.assign(veredito="Não revisado")
        edited = st.data_editor(
            review, hide_index=True, use_container_width=True, num_rows="fixed", key=f"review_{key}",
            disabled=list(result.events.columns),
            column_config={"veredito": st.column_config.SelectboxColumn(
                "Veredito", options=["Não revisado", "Correto", "Falso positivo"], required=True),
                "confidence": st.column_config.NumberColumn("Confiança", format="%.2f")})
        done = int((edited["veredito"] != "Não revisado").sum())
        st.caption(f"{done} de {len(edited)} detecções revisadas. Vereditos não encontram golpes perdidos.")
        st.download_button("Exportar revisão", edited.to_csv(index=False).encode(), "revisao.csv", "text/csv")
    with r2:
        st.markdown("**Ir até uma detecção**")
        if result.events.empty:
            st.info("Sem detecções para revisar.")
        else:
            idx = st.selectbox("Evento", list(result.events.index), format_func=lambda i: (
                f"{result.events.at[i, 'event_id']} · {result.events.at[i, 'time_seconds']:.2f}s · "
                f"Lutador {result.events.at[i, 'boxer']} · {HAND_PT[result.events.at[i, 'hand']]}"))
            play(video, start=float(result.events.at[idx, "time_seconds"]) - 2.0)
            st.caption("O vídeo começa ~2 s antes do evento.")

    st.divider()
    st.markdown("**2. Gabarito manual completo**")
    st.caption("Uma linha para CADA golpe visível, inclusive os que o modelo perdeu. Use a mão anatômica do lutador.")
    empty = pd.DataFrame({"time_seconds": pd.Series(dtype=float), "boxer": pd.Series(dtype=str),
                          "hand": pd.Series(dtype=str)})
    st.download_button("Baixar modelo de gabarito (CSV)", b"time_seconds,boxer,hand\n", "gabarito.csv", "text/csv")
    uploaded = st.file_uploader("Ou envie seu gabarito (CSV)", type=["csv"], key=f"gt_file_{key}")
    bundled = folder / "ground_truth.csv"
    labels = empty
    if uploaded is not None:
        try:
            labels = pd.read_csv(uploaded)
            st.dataframe(labels, hide_index=True, use_container_width=True)
        except Exception as exc:  # CSV malformado vindo do usuário
            st.error(f"Não foi possível ler o CSV: {exc}")
    elif bundled.is_file() and st.toggle("Usar o gabarito que acompanha esta análise", value=True):
        labels = pd.read_csv(bundled)
        st.dataframe(labels, hide_index=True, use_container_width=True, height=220)
    else:
        labels = st.data_editor(
            empty, num_rows="dynamic", hide_index=True, use_container_width=True, key=f"gt_editor_{key}",
            column_config={
                "time_seconds": st.column_config.NumberColumn("Tempo (s)", min_value=0.0, step=0.04, format="%.2f"),
                "boxer": st.column_config.SelectboxColumn("Lutador", options=["1", "2"]),
                "hand": st.column_config.SelectboxColumn("Mão", options=["left", "right"])})
    tolerance = st.slider("Tolerância de pareamento (s)", 0.08, 0.60, 0.24, 0.04)
    if st.checkbox("Confirmo que rotulei TODOS os golpes do clipe"):
        try:
            truth = clean_labels(labels)
            if truth.empty:
                st.warning("Inclua os tempos dos golpes reais primeiro.")
            elif truth["time_seconds"].max() > result.duration + 0.5:
                st.warning("Há rótulos depois do fim do vídeo. Confira os tempos.")
            else:
                rep = evaluate(result.events, truth, tolerance)
                m = st.columns(3)
                m[0].metric("Precisão", f"{rep['precision']:.1%}", help="Detecções corretas / todas as detecções")
                m[1].metric("Recall", f"{rep['recall']:.1%}", help="Golpes encontrados / todos os golpes rotulados")
                m[2].metric("F1", f"{rep['f1']:.1%}")
                st.caption(f"Pareados: {rep['tp']} · Detecções extras: {rep['fp']} · Golpes perdidos: {rep['fn']}")
                with st.expander("Ver golpes perdidos e detecções sem par"):
                    st.markdown("**Golpes perdidos pelo modelo**")
                    st.dataframe(rep["missed"], hide_index=True, use_container_width=True)
                    st.markdown("**Detecções sem golpe correspondente**")
                    st.dataframe(rep["false_positives"], hide_index=True, use_container_width=True)
                    st.markdown("**Pares encontrados**")
                    st.dataframe(rep["matches"], hide_index=True, use_container_width=True)
        except (ValueError, TypeError) as exc:
            st.error(f"Corrija o gabarito: {exc}")
    else:
        st.info("As métricas só aparecem depois de confirmar que o clipe inteiro foi rotulado.")

with tab_upload:
    section("Analise seu próprio clipe")
    if PUBLIC_MODE:
        st.warning("Versão hospedada: comece com 5 a 15 s e resolução 640. O processamento em CPU é lento. "
                   "Uploads são temporários e visíveis só nesta sessão. Não envie vídeos sensíveis ou com "
                   "pessoas que não autorizaram o uso da imagem.")
    else:
        st.caption("Envie um MP4 com dois lutadores e câmera estável. Cada execução fica salva em runs/.")
    clip = st.file_uploader(f"MP4 até {MAX_UPLOAD_MB} MB / 60 s", type=["mp4"])
    too_big = clip is not None and clip.size > MAX_UPLOAD_BYTES
    if too_big:
        st.error(f"Arquivo acima de {MAX_UPLOAD_MB} MB.")
    c1, c2 = st.columns(2)
    imgsz = c1.select_slider("Resolução da inferência de pose", options=[640, 960, 1280], value=960,
                             help="640 é mais rápido; 960 é o padrão; 1280 ajuda com lutadores pequenos, mas é lento.")
    min_ext = c2.slider("Avanço mínimo do punho (troncos)", 0.20, 0.60, 0.34, 0.02,
                        help="Valores menores contam mais (e erram mais); maiores perdem golpes curtos.")
    if st.button("Analisar luta", type="primary", disabled=clip is None or too_big, use_container_width=True):
        try:
            run_dir, info = create_run(clip, RUNS)
        except (ValueError, OSError) as exc:
            st.error(f"Clipe recusado: {exc}")
        else:
            st.info(f"Processando {info.duration:.1f}s · {info.width}×{info.height} · {info.fps:.1f} FPS.")
            with st.spinner("Detectando os lutadores e contando tentativas de golpe..."):
                job = process_run(run_dir, imgsz=imgsz, min_extension=min_ext)
            if not job.ok:
                st.error(job.message)
                with st.expander("Detalhes do erro"):
                    st.code(job.log or "Sem log")
            else:
                label = f"Upload {run_dir.name[:15]} · {clip.name[:20]}"
                if PUBLIC_MODE:
                    st.session_state.setdefault("my_runs", []).insert(0, (label, job.output_dir))
                else:
                    label = next((lbl for lbl, p in list_runs(RUNS) if p == job.output_dir), label)
                st.session_state["next_dataset"] = label
                st.session_state["flash_msg"] = f"Concluído: {clip.name}. O resultado já está selecionado."
                st.rerun()
    st.markdown("**Alternativa: linha de comando**")
    st.code("python -m boxing_tracker.pipeline --source videos/luta.mp4 --output-dir outputs/local --show",
            language="bash")
    st.caption("Na primeira execução o YOLO baixa os pesos do modelo de pose (~6 MB).")

st.markdown("<div style='text-align:center;color:#5f7796;font-size:.78rem;margin-top:30px'>"
            "BOXING TRACKER · VISÃO COMPUTACIONAL EXPERIMENTAL · ESTIMATIVAS DE TENTATIVAS DE GOLPE</div>",
            unsafe_allow_html=True)
