import { parseOsu } from "./core/formats/osu";

export const demoText = `osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 3

[Metadata]
Title:Demo
Artist:Demo
Creator:Demo
Version:4K

[Difficulty]
CircleSize:4
HPDrainRate:7
OverallDifficulty:8

[Events]
0,0,"bg.jpg",0,0
2,2800,4000

[TimingPoints]
0,500,4,1,0,100,1,0

[HitObjects]
64,192,500,1,0,0:0:0:0:
192,192,750,1,0,0:0:0:0:
320,192,1000,1,0,0:0:0:0:
448,192,1250,1,0,0:0:0:0:
64,192,1500,128,0,2000:0:0:0:0:
320,192,1500,1,0,0:0:0:0:
192,192,2250,128,0,2750:0:0:0:0:
448,192,2500,1,0,0:0:0:0:`;

export const demoChart = parseOsu(demoText);