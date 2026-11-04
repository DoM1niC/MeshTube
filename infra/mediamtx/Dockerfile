# MediaMTX für MeshTube — nutzt das eigene 3DNS-Build (nightly).
# Debian-Basis, damit runOnAvailable/Unavailable curl haben (das offizielle
# Scratch-Image hätte keins — dann liefe nur der Control-API-Poller als Backstop)
# und ffmpeg für die Ton-Brücke des Multistreamings (Opus → AAC für RTMP-Ziele).
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/*

# Eigenes MediaMTX-Binary (rohe ELF-Datei, keine Archiv-Extraktion nötig)
ARG MEDIAMTX_URL=https://git.3dns.eu/3DNS/mediamtx/releases/download/nightly/mediamtx
RUN curl -fsSL "$MEDIAMTX_URL" -o /usr/local/bin/mediamtx \
  && chmod +x /usr/local/bin/mediamtx

COPY mediamtx.yml /mediamtx.yml

# RTMP, HLS, WebRTC (WHIP/WHEP + ICE), MoQ (HTTP/2 + HTTP/3 + nativ), Control-API
EXPOSE 1935 8888 8889 8189/udp 8892 8892/udp 8893/udp 9997

ENTRYPOINT ["/usr/local/bin/mediamtx", "/mediamtx.yml"]
