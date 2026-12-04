#!/usr/bin/env bash
# Build the final demo video from the Playwright recording (video/*.webm).
# Output: video/demo.mp4 (H.264, 1280x720, burned-in English captions).
set -euo pipefail
cd "$(dirname "$0")/.."
RAW=$(ls video/*.webm | head -1)
FONT=$(fc-match -f '%{file}' "Noto Sans:weight=bold" 2>/dev/null || echo /usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf)
FONT_R=$(fc-match -f '%{file}' "Noto Sans" 2>/dev/null || echo /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf)
mkdir -p video/build

# 1) Normalise the recording.
ffmpeg -v error -y -i "$RAW" -vf "fps=30,format=yuv420p" -c:v libx264 -preset medium -crf 20 video/build/main.mp4

# 2) Title + end cards (3s each).
ffmpeg -v error -y -f lavfi -i color=c=0x0a0e13:s=1280x720:d=3:r=30 \
  -vf "drawtext=fontfile=$FONT:text='Solana Token DD Agent':fontsize=54:fontcolor=0xe6edf3:x=(w-text_w)/2:y=280,drawtext=fontfile=$FONT_R:text='CoinGecko Long Tail hackathon · AI Agents':fontsize=24:fontcolor=0x8b9bb0:x=(w-text_w)/2:y=360" \
  -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p video/build/title.mp4
ffmpeg -v error -y -f lavfi -i color=c=0x0a0e13:s=1280x720:d=3:r=30 \
  -vf "drawtext=fontfile=$FONT:text='Data powered by CoinGecko':fontsize=40:fontcolor=0xe6edf3:x=(w-text_w)/2:y=300,drawtext=fontfile=$FONT_R:text='Open source — demo and repository links in the description':fontsize=23:fontcolor=0x8b9bb0:x=(w-text_w)/2:y=370" \
  -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p video/build/end.mp4

# 3) Captions (timed to title+main timeline).
cat > video/build/captions.srt <<'SRT'
1
00:00:03,200 --> 00:00:09,000
One click turns any Solana token into a due-diligence memo — every figure sourced.

2
00:00:09,000 --> 00:00:15,000
A trending micro-cap: High risk. $38k liquidity, 99% in one pool, 32% daily volatility.

3
00:00:15,000 --> 00:00:21,000
Ask the memo: answers come from computed facts, each with its evidence source.

4
00:00:21,000 --> 00:00:28,000
Now a live run on Raydium by mint address. Each trace step is a real tool call.

5
00:00:28,000 --> 00:00:36,000
CoinGecko history, DEX pools, Solana RPC control checks — failures degrade to "unknown", never hidden.

6
00:00:36,000 --> 00:00:43,000
The memo: risk rating, why it moved vs SOL, peers, and a full source table.

7
00:00:43,000 --> 00:00:47,500
Downloadable as Markdown. Data powered by CoinGecko.
SRT

# 4) Concat cards + main, burn captions.
ffmpeg -v error -y -i video/build/title.mp4 -i video/build/main.mp4 -i video/build/end.mp4 \
  -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1:a=0,subtitles=video/build/captions.srt:force_style='FontName=Noto Sans,FontSize=19,PrimaryColour=&H00FFFFFF,OutlineColour=&H90000000,BorderStyle=3,Outline=1,Shadow=0,MarginV=26'[v]" \
  -map "[v]" -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart video/demo.mp4

ffprobe -v error -show_entries format=duration,size -of default=noprint_wrappers=1 video/demo.mp4
