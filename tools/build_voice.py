#!/usr/bin/env python3
"""Generate the short pre-recorded guidance clips in indoor-nav-miniprogram/audio/.

Requires edge-tts and ffmpeg.
"""

import asyncio
import subprocess
import tempfile
from pathlib import Path

import edge_tts

OUT = Path(__file__).resolve().parent.parent / "indoor-nav-miniprogram" / "audio"
CLIPS = {
    "start": "开始导航",
    "left": "前方左转",
    "right": "前方右转",
    "lift": "前方乘坐升降机",
    "escalator": "前方乘坐扶手电梯",
    "stairs": "前方走楼梯",
    "floor": "请确认所在楼层",
    "offroute": "注意，您已偏离路线",
    "rerouted": "已为您重新规划路线",
    "arrive": "已到达目的地附近",
    "calibrate": "请重新校准位置",
}


async def main():
    OUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for key, text in CLIPS.items():
            raw = Path(tmp) / f"{key}.mp3"
            await edge_tts.Communicate(text, "zh-CN-XiaoxiaoNeural").save(str(raw))
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-ac", "1", "-ar", "22050",
                            "-b:a", "24k", str(OUT / f"{key}.mp3")], check=True)
    print(sum(p.stat().st_size for p in OUT.glob("*.mp3")) // 1024, "KiB")


asyncio.run(main())
