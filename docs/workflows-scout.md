# Разведка воркфлоу ComfyUI — 04.12.2026

> **Снимок на 04.12.2026, частично устарел.** RTX Video Super Resolution с тех пор подключён (`rtx-upscale-video`,
> `rtx-upscale-image`), замер — в [notes.md](notes.md), «05.12 — RTX VSR на карте». Остальное не перепроверялось.

Что ещё можно сделать действиями sepia: что уже лежит на диске, что стоит скачать и что открывается только со входом.
Список — для решения владельца: здесь ничего не скачано, чужие графы в репозиторий не кладём.

Ничего не скачано в `~/Desktop/ComfyUI` и не установлено, ComfyUI не запускался. Один архив с Civitai (14 МБ, граф Qwen Segment Inpaint) скачан в черновую папку сессии, чтобы прочитать список нод; остальное проверено по описаниям и по файлам на диске.

## Главное

1. **Против мерцания и мыла на видео есть два кандидата, и оба почти не требуют установки.**
   - **RTX Video Super Resolution** уже стоит (нода и библиотека NVIDIA на месте, моделей качать не надо). В `docs/notes.md` и в коде sepia его нет — с ESRGAN и SeedVR2 его не сравнивали. По чужим замерам он в разы быстрее ESRGAN и не «пластмассит» кожу, но шум в исходнике усиливает.
   - **RelayVSR** — новый апскейлер видео (ноябрь 2026), ноды уже в ядре ComfyUI 0.46, шаблон лежит на диске. Нужно скачать только модель: 5,3 ГБ на вариант x2. По чужому замеру на карте 16 ГБ: 5 секунд видео в 4x за 49–55 с против 429–432 с у SeedVR2 в 2x.
2. **Настройкой SeedVR2 мерцание не убирается.** Описания ноды говорят то же, что показал замер 04.12: перекрытие пачек лечит только стыки, а дрожание мелких деталей — свойство покадровой достройки.
3. **Без единой загрузки можно добавить ещё четыре действия:** интерполяция до 60 к/с, «картинка → видео» на Wan 2.2, замена лица ReActor, стиль по образцу на Krea 2.
4. **Чего на диске нет.** ComfyUI — 0.46.0. Чекпоинтов SDXL/Pony, LoRA для Wan и LTX, моделей MMAudio, Foley, CosyVoice, SAM2 и Wan Animate на диске нет. Поэтому графы с IPAdapter, ControlNet SDXL, UltimateSDUpscale и звуком «как есть» не запустятся.

Как читать пометки: **[диск]** — сам видел файл или строку кода; **[API]** — сам получил ответ API Hugging Face, Civitai или GitHub; **[страница]** — открыл страницу, цифры взяты из её пересказа; **[поиск]** — только из выдачи поиска, страницу не открывал.

---

## 1. Уже лежит на диске и не подключено

| Граф | Что делает | Модели | Насколько просто сделать действием sepia |
|---|---|---|---|
| `~/Desktop/ComfyUI/custom_nodes/comfyui_nvidia_rtx_nodes/example_workflows/rtx_video_upscale.json` | Апскейл видео RTX VSR в 1–4 раза. Есть режимы под сжатое видео, под чистое (`HIGHBITRATE_*`), и отдельно шумодав и антиразмытие без смены размера | Не нужны: библиотека `nvidia-vfx 0.2.0.0` (577 МБ) уже в venv **[диск]** | Очень просто: 5 нод, все из ядра плюс одна RTX. Входы: ролик, множитель, качество. Оговорка ниже |
| `.../comfyui_nvidia_rtx_nodes/example_workflows/rtx_image_upscale.json` | То же для фото | Не нужны | Очень просто: 4 ноды |
| `.../comfyui_nvidia_rtx_nodes/example_workflows/rtx_video_frame_generation.json` | Достройка кадров в 2–16 раз (30 → 60 к/с), сама находит смену сцены | Не нужны. Требует карту 40-й серии и новее — 5060 Ti подходит | Просто: вход — ролик и множитель; частоту кадров граф пересчитывает сам |
| `.../comfyui_nvidia_rtx_nodes/example_workflows/rtx_video_full_workflow.json` | Апскейл + достройка кадров + HDR одним графом | Не нужны | Взять без HDR-ветки: обычный плеер HDR-данные покажет неверно |
| `~/Desktop/ComfyUI/venv/lib/python3.14/site-packages/comfyui_workflow_templates_json/templates/utility_video_frame_interpolation.json` | Интерполяция кадров RIFE или FILM нодами ядра | `models/frame_interpolation/rife49.pth` есть **[диск]**; в шаблоне по умолчанию стоит `film_net_fp16.safetensors` (69 МБ, нет) — подставить rife49 | Просто: ролик и множитель. Запасной путь, если RTX-достройка не понравится |
| `.../templates/video_wan2_2_14B_i2v.json` | Картинка → видео, Wan 2.2 I2V, 81 кадр | Шаблон ждёт fp8-файлы и LoRA, которых нет. Но на диске есть `unet/DasiwaWAN22I2V14BTastysinV8_q8{High,Low}.gguf` — по карточке автора работают без LoRA за 4 шага **[API]**; энкодер и VAE есть | Средне: заменить два `UNETLoader` на `UnetLoaderGGUF` и выключить LoRA. Входы: картинка и текст. Работает на пределе памяти, минуты на ролик |
| `.../templates/image_krea2_turbo_int8_image_style_reference.json` | Krea 2: новая картинка в стиле 1–3 образцов | `loras/krea2/krea2_style_reference.safetensors`, `qwen3vl_4b_fp8_scaled`, `qwen_image_vae` есть; модель в шаблоне — базовая Turbo (удалена), подставить `krea2_pn_fp8` | Средне. Не проверено, что PN дружит с этой LoRA. Ветку с LLM-дописыванием промпта выключить |
| `.../templates/image_qwen_image_edit_2511.json` | Замена материала: предмет + образец материала | Всё есть, если заменить загрузчик на GGUF, как в `product-scene` | Просто: это тот же граф, что «Товар в сцене», с двумя картинками и другим текстом |
| Нода `comfyui-reactor` (готового примера в папке нет) | Замена лица на фото и видео | `insightface/inswapper_128.onnx`, `facerestore_models/{codeformer,GFPGAN,GPEN}` есть **[диск]** | Просто, но граф собрать руками: две картинки → `ReActorFaceSwap` → сохранить. Не проверял, в какой папке нода ищет inswapper |
| `~/Desktop/ComfyUI/custom_nodes/ComfyUI-WanVideoWrapper/example_workflows/wanvideo_2_1_14B_SteadyDancer_pose_control_example_01.json` и свой `video/wanvideo_SteadyDancer_example_03.json` | Перенос движения с видео на персонажа с картинки | Модель в GGUF есть (`unet/Wan21_I2V_SteadyDancer_...Q6_K...gguf`), ViTPose и YOLO есть. Нет только ускоряющей LoRA (738 МБ, см. B3) | Средне: два входа (картинка, ролик-образец). Без LoRA пойдёт на 20–30 шагах — долго |
| `~/Desktop/ComfyUI/user/default/workflows/video/ltx2322BGGUFWORKFLOWS_v10/*.json` | LTX-2.3: картинка → видео со звуком, картинка + аудио → видео, видео → видео | Модель, энкодеры, VAE есть. В графах другие имена файлов, и нет дистилл-LoRA rank 105 (2,6 ГБ). Официальная `ltx-2.3-22b-distilled-lora-384.safetensors` лежит в кэше HF, но не в `models/loras` **[диск]** | Средне: поправить имена, решить с LoRA (см. B6) |
| `.../custom_nodes/comfyui-mmaudio/example_workflows/mmaudio_test.json`, `.../ComfyUI-HunyuanVideo-Foley/example_workflows/HunyuanVideoFoleyExample.json`, свой `video/video-audio.json` | Звук к немому видео | **Моделей нет** (см. B1) | Сам граф простой: ролик и текст |

**Оговорка про RTX VSR.** В README ноды написано, что нужен PyTorch с CUDA 13.0 и новее, а у вас torch 2.10 с CUDA 12.8. Нода при старте загружается без ошибки (лог от 04.12 00:02), но сам апскейл я не запускал. Проверка — один прогон на куске 24–27 с тем же счётом резкости и мерцания, что в notes.md.

**Чего ждать от RTX VSR по чужим замерам.**
- RTX 5090, 362 кадра 960×540 → 1080p: 11,2 с против ~109 с у Real-ESRGAN x2plus **[страница]** (ai-muninn.com).
- Тот же автор советует для чистого или сгенерированного видео режимы `HIGHBITRATE_*`: обычные рассчитаны на сжатое видео и могут пересушить текстуру.
- Одна картинка 1280×720 в 4x: 1,86 с против 3,13 с у RealESRGAN_x4plus; фактуру ткани и кожи держит лучше, шум усиливает **[страница]** (cosmo-edge.com).
- Единственное сравнение мерцания: 1,18 у RTX VSR против 0,98 у RelayVSR относительно исходника, детали 2,7× против 4,8× **[страница]** (nanoai.run/relayvsr; метод счёта не описан, с вашей метрикой не сопоставим).

**Про длинные ролики.** Кадры в ComfyUI лежат в памяти несжатыми: 180 кадров 3008×2240 — около 14,5 ГБ RAM. Ролик 49 с и для RTX VSR, и для RelayVSR надо гнать кусками, как уже делает `ops/seedvr2-chunks.py`.

---

## 2. Стоит скачать

### A. Апскейл видео

**A1. RelayVSR — первым делом.**
- Ссылки: модели https://huggingface.co/Comfy-Org/RelayVSR, код https://github.com/kopperx/RelayVSR, статья https://arxiv.org/abs/2609.37850
- Авторы: Xijun Wang и др. Лицензия Apache-2.0 (код и веса) **[API]**.
- Что делает: большая модель на базе Wan 2.2 5B обрабатывает каждый 15-й кадр, маленький декодер переносит детали на все остальные. Один шаг, ровно 2x или 4x, звук и частота кадров сохраняются.
- Ноды: `RelayVSRConditioning`, `VSRDecode` — **есть**, в ядре (`comfy_extras/nodes_wan.py`) **[диск]**. Графы **есть**: шаблоны `utility_relayvsr_video_x2_upscale.json` и `..._x4_upscale.json`.
- Модели — **нет**:
  - x2: `relayvsr_x2_lightx2v_int8_convrot.safetensors` 5,16 ГБ + `relayvsr_flash_vae_x2_fp32.safetensors` 128 МБ;
  - x4: `relayvsr_x4_int8_convrot.safetensors` 5,16 ГБ + `relayvsr_flash_vae_x4_fp32.safetensors` 128 МБ **[API]**.
- Память и время:
  - карта 16 ГБ, 124 кадра 544×960 → 4x (2176×3840): 49–55 с, 15,0–15,1 ГБ плюс 1,8 ГБ ушло в общую память; SeedVR2 на тех же роликах в 2x — 429–432 с **[страница]** (note.com/ullstudio);
  - RTX 4090: x2 до 1472×2560 — 35 с и 13 ГБ; x4 — 115 с и 22 ГБ **[страница]** (note.com/kongo_jun);
  - RTX 5090, 124 кадра 1344×768 → 2x: 5,8 с, 11,6 ГБ **[страница]**.
- Мерцание по тому же тесту на 16 ГБ: разница соседних кадров на 0–21 % больше исходника (у SeedVR2 там на 2–13 % меньше — он сглаживает), глазом автор мерцания не увидел. Раз в 15 кадров на живых съёмках всплеск детализации на 25–33 %, гаснет за два кадра — это может быть видно как пульсация.
- Слабые места: волосы и шерсть слипаются сильнее, чем у SeedVR2; кожа краснеет; лёгкий «почерк Wan». На весах x2 у одного автора разваливался рот — он советует считать 4x и уменьшать.
- Почему подходит: единственный найденный вариант, где и достройка деталей, и минуты вместо часов. Ролик 1504×1120 в 2x даст 3008×2240 — на таком входе никто не мерил, скорее всего понадобятся куски по 2–3 с.
- На Civitai есть граф с собственной нодой автора: «LC Relay VSR Upscale», lonecatone23 — https://civitai.com/models/3043472. Не советую: это не родные ноды (автор пишет об этом сам), нужен его пакет нод, и модели он качает сам при первом запуске.

**A2. FlashVSR 1.1 через уже стоящий WanVideoWrapper — запасной вариант.**
- Граф **есть**: `.../ComfyUI-WanVideoWrapper/example_workflows/wanvideo_1_3B_FlashVSR_upscale_example.json`, все ноды на месте **[диск]**.
- Модели — **нет**, https://huggingface.co/Kijai/WanVideo_comfy/tree/main/FlashVSR : `Wan2_1-T2V-1_3B_FlashVSR_fp32` 5,68 ГБ + `LQ_proj_model_bf16` 0,58 ГБ + `TCDecoder_fp32` 0,18 ГБ **[API]**. Текст-энкодер `umt5-xxl-enc-bf16` **есть**.
- Автор метода: OpenImagingLab, https://github.com/OpenImagingLab/FlashVSR, Apache-2.0.
- Память и время на 16 ГБ: замеров именно для этой обёртки не нашёл. В статье RelayVSR на A100 FlashVSR-Tiny: 7,8 к/с и 24,4 ГБ против 29,3 к/с и 13,8 ГБ у RelayVSR. В обзорах пишут, что в ComfyUI качество ниже, чем в официальном коде **[поиск]**.
- Граф на Civitai: «Friendly FLASHVSR», RusselX — https://civitai.com/models/2089506. Он на другой ноде (`ComfyUI-FlashVSR_Ultra_Fast`, GPL-3, не обновлялась с ноября 2025) — её пришлось бы ставить.
- Качать только если RelayVSR не устроит.

**A3. Встроенный SeedVR2 вместо ноды numz — как опыт, не как лекарство.**
- В ядре есть свои ноды SeedVR2 (`SeedVR2TemporalChunk`, `SeedVR2TemporalMerge`, параметр перекрытия, коррекция цвета) и шаблон `utility_seedvr2_3b_int8_upscale_video.json` **[диск]**.
- Модели — **нет** под этими именами: `seedvr2_3b_int8_convrot.safetensors` 3,46 ГБ + `seedvr2_ema_vae_fp16.safetensors` 0,5 ГБ, https://huggingface.co/Comfy-Org/SeedVR2, Apache-2.0 **[API]**. В том же репозитории есть `seedvr2_3b_fp8_e4m3fn` на 3,39 ГБ — похоже, это тот же файл, что у вас в `models/SEEDVR2`. Примет ли его встроенный загрузчик из другой папки — не проверено.
- Про настройки текущей ноды (README numz и обзоры **[поиск]**): пачка — чем больше, тем ровнее, в идеале на весь план; перекрытие 1–4 лечит только стыки пачек; `uniform_batch_size` выравнивает хвост; коррекция цвета — LAB. Рябь на мелкой фактуре перекрытие «смягчает, но не лечит».

**A4. Доводка малым денойзом на Wan 2.2 (низкий шум) — если нужна именно дорисовка.**
- Граф: «2_steps_WAN2.2 … upscale video with t2v_low_noise_14b», Viennar — https://civitai.com/models/1880178. Денойз 0,015–0,15; выше — уплывают лица. Автор гонял только на 8 ГБ и низком разрешении.
- Модели — **нет**: нужен низкошумный T2V (на диске только I2V): `Wan2.2-T2V-A14B-LowNoise-Q4_K_M.gguf` 9,65 ГБ или Q5_K_M 10,8 ГБ (QuantStack/Wan2.2-T2V-A14B-GGUF **[API]**) + LoRA `wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise` 1,23 ГБ. Энкодер и VAE **есть**.
- Память и время: минуты на 5 секунд, окно 81–121 кадр, длинный ролик — кусками со швами. Замеров на 16 ГБ для 1080p не нашёл.
- Вариант на Wan 2.2 5B: zardozai — https://civitai.com/models/1906090; нужна модель 5B, её на диске нет.
- Ставлю последним: медленно и рискованно для лиц.

### B. Под модели, которые уже есть

**B1. Звук к видео: MMAudio или HunyuanVideo-Foley (ноды и графы уже на диске, нет моделей).**
- MMAudio: https://huggingface.co/Kijai/MMAudio_safetensors — `mmaudio_large_44k_v2_fp16` 2,06 ГБ + `apple_DFN5B-CLIP-ViT-H-14-384_fp16` 1,97 ГБ + `mmaudio_synchformer_fp16` 0,48 ГБ + `mmaudio_vae_44k_fp16` 0,61 ГБ = 5,1 ГБ **[API]**.
- Foley: https://huggingface.co/phazei/HunyuanVideo-Foley — `hunyuanvideo_foley_fp8_e4m3fn` 5,34 ГБ (или `..._xl_fp8_e4m3fn` 3,75 ГБ) + `synchformer_state_dict_fp16` 0,48 ГБ + `vae_128d_48k_fp16` 0,74 ГБ **[API]**. Докачивает ли нода что-то ещё сама — не проверял.
- Графы на Civitai: «Boba's MMAudio Workflow», версия Comfy Core, HungryBoba — https://civitai.com/models/2232840; для длинных роликов кусками по 15 с — «MMAudio Batch Soundifier», Ponder_Stibbons — https://civitai.com/models/2168550
- Память и время не проверял. Действие получается простое: ролик и пара слов о звуке. Достаточно одной из двух моделей.

**B2. Ракурсы из одной картинки (товар или персонаж с 8 сторон).**
- Графы **есть**: шаблоны `templates-1_click_multiple_character_angles-v1.0.json` и `template_qwen_multiangle.app.json`.
- Модели: Qwen-Edit 2511 GGUF, Lightning, энкодер, VAE — **есть**. **Нет** одной LoRA: `qwen-image-edit-2511-multiple-angles-lora.safetensors` 295 МБ, https://huggingface.co/fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA **[API]**; лицензию не смотрел.
- Память и время — как у «Смены стиля» (14 ГБ, около минуты на кадр). Один вход, полезно и для карточек товара.

**B3. Перенос движения SteadyDancer — докачать одну LoRA.**
- **Нет** только `lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors` 738 МБ, https://huggingface.co/Kijai/WanVideo_comfy/tree/main/Lightx2v **[API]**. Модель в GGUF, ViTPose, YOLO, CLIP Vision, энкодер, VAE — **есть**. Обёртка читает GGUF из `unet/` **[диск]**.
- Графы — на диске (см. раздел 1). Память на пределе (модель 13,7 ГБ, нужна выгрузка блоков), минуты на ролик; сам не мерил.

**B4. Wan Animate: перенос движения и замена персонажа в видео — тяжёлый вариант.**
- Графы **есть**: `.../ComfyUI-WanAnimatePreprocess/example_workflows/WanAnimate_native_example_01.json`, `.../ComfyUI-WanVideoWrapper/example_workflows/wanvideo_WanAnimate_example_01.json`, свой большой граф; в ядре есть шаблон `video_wan_animate2.json` (Wan Animate 2, без извлечения позы, 25,7 ГБ моделей по данным шаблона).
- **Нет**: `Wan2.2-Animate-14B-Q4_K_M.gguf` 11,5 ГБ (Q5_K_M 13,0 ГБ), https://huggingface.co/QuantStack/Wan2.2-Animate-14B-GGUF **[API]**; LoRA relight 1,44 ГБ; LoRA из B3; `sam2.1_hiera_base_plus` 0,16–0,32 ГБ (Kijai/sam2-safetensors); `vitpose-l-wholebody.onnx` (на диске только вариант h).
- Всего около 14 ГБ. Влезет ли Animate 2 в 16 ГБ — не знаю. Брать, только если перенос движения нужен всерьёз; сначала B3.

**B5. Удаление фона — BiRefNet нодами ядра.**
- Граф **есть**: шаблон `utility_birefnet_remove_background.json`; ноды `LoadBackgroundRemovalModel` и `RemoveBackground` в ядре **[диск]**.
- **Нет**: `birefnet.safetensors` 444 МБ, https://huggingface.co/Comfy-Org/BiRefNet, MIT **[API]**. Там же `lucida.safetensors` 885 МБ — что это, не выяснял.
- Один вход, на выходе PNG с прозрачностью и маска. Лёгкое, секунды. Годится и как первая половина «заменить фон».
- Без загрузок: попросить Qwen-Edit «сделай фон белым» в существующем графе — это перерисовка, не вырезка.

**B6. LTX-2.3: оживить свои графы «картинка → видео со звуком» и «картинка + аудио → видео».**
- **Нет**: `ltx-2.3-22b-distilled-lora-dynamic_fro09_avg_rank_105_bf16.safetensors` 2,59 ГБ, https://huggingface.co/Kijai/LTX2.3_comfy/tree/main/loras **[API]**. Либо без загрузки взять официальную LoRA 384 из кэша HF. В графе I2V ещё прописан `LTX-2-Image2Vid-Adapter.safetensors` — нет, размер и нужность не проверял.
- Свежая версия тех же графов: «LTX-2.3 22B GGUF WORKFLOWS 12GB VRAM» v1.1 от 21.04.2026, Urabewe — https://civitai.com/models/2443867 (у вас более ранняя).
- «Говорящая картинка» по аудио: OatisAI_Forge, обновлён 01.12.2026 под ComfyUI 0.45+ — https://civitai.com/models/2597845. Автор держит ролики 22–25 с на 12 ГБ при 768×1152.

**B7. Перерисовка области (inpaint) по словам: SAM3 из ядра + Qwen-Edit.**
- В ядре есть сегментация по тексту (`comfy_extras/nodes_sam3.py`) и шаблон `utility_image_segment_sam3.json`. **Нет** `sam3.1_multiplex_fp16.safetensors` (около 1,7 ГБ по данным шаблона), https://huggingface.co/Comfy-Org/sam3.1 — размер и лицензию сам не проверял.
- Готовый граф: «QWEN Image Edit 2511 Segment Inpaint, swap, local edit», yorgash — https://civitai.com/models/2257259. Архив открыл: модели Qwen у вас есть, но не хватает нод `InpaintCropImproved`, `InpaintStitchImproved`, `LoadSAM3Model`, `SAM3Segmentation`, `LoadImageWithSwitch`, `ImageTransformResizeAbsolute`, `intToFloat _O`, и граф ждёт `sam3.pt` (pickle).
- Для sepia проще собрать своё: «назови, что заменить» → маска SAM3 → Qwen-Edit. Расширение кадра (outpaint) Qwen-Edit делает одной инструкцией без новых моделей; качество не проверял.

### C. Новое для фото

**C1. PiD (NVIDIA Pixel Diffusion Decoder): 4x прямо из латента Krea 2 и Qwen.**
- Что делает: вместо обычного VAE-декодера за 4 шага отдаёт картинку в 4 раза больше (1024 → 4096). У PiD есть вариант под латент Qwen-Image, а Krea 2 и Qwen-Edit у вас оба идут через `qwen_image_vae`. То есть это «4K-выход» для уже подключённых пайплайнов. Любое готовое фото — через кодирование тем же VAE.
- Ноды: `PiDConditioning` с вариантом `qwenimage` — **есть** в ядре (`comfy_extras/nodes_pid.py`) **[диск]**; шаблон `utility_pid_latent_upscale_dit.json` **есть** (в нём пример на Z-Image, подставить свою модель).
- **Нет**: `pid_1.5_qwenimage_1024_to_4096_4step_int8_convrot.safetensors` 1,59 ГБ (bf16 — 2,8 ГБ) + `gemma_2_2b_it_elm_fp8_scaled.safetensors` 2,62 ГБ, https://huggingface.co/Comfy-Org/PixelDiT **[API]**. Лицензия помечена «other» — условия NVIDIA прочитать до использования для клиентов.
- Граф для готовых фото: «PiD Nvidia Tiled Upscaler», Kolgotochnik — https://civitai.com/models/2731986
- Память и время на 16 ГБ: не нашёл; в описаниях выход 4096 называют тяжёлым.

**C2. Kandinsky ImageSR 2.0 — апскейл фото «без выдумок».**
- Что делает: один шаг, x2 или x4, без промпта; по описаниям держит сходство лица и не дорисовывает лишнего. Вышел 26.11.2026. Веса и код MIT: https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0 **[API]**.
- Ноды — **нет**, на выбор:
  - https://github.com/filliptm/ComfyUI-FL-KandinskySR (MIT, 61 звезда, обновлён 01.12.2026; тот же автор, что у вашей ноды CosyVoice3);
  - https://github.com/PedroMarinhoDev/ComfyUI-KandinskySR (GPL-3, 74 звезды, по README ничего не ставит через pip) **[API]**.
- Модели — **нет**: `kandinsky_image_sr_2.0_int8_convrot` 5,14 ГБ или GGUF Q4–Q8 2,0–4,2 ГБ (https://huggingface.co/Abiray/Kandinsky-ImageSR-2.0-GGUF) + VAE FLUX.1 `ae.safetensors` 0,34 ГБ.
- Память и время: 1024×1024 в 4x на int8 — 7,2 ГБ и 9,2 с на RTX 4090 **[страница]** (README PedroMarinhoDev); у ноды filliptm пик около 13 ГБ **[поиск]**.
- Граф: https://civitai.com/models/3072787 (d0z0z0d884, выложен 03.12.2026). У файла на Civitai отметка проверки «pickle: Error» — это JSON, но перед открытием глянуть глазами.
- Почему подходит: закрывает «мыло ESRGAN» на фото без тяжести SeedVR2 7B. Сравнения с SeedVR2 никто не публиковал.

**C3. Перенос освещения.**
- Без загрузок: Qwen-Edit 2511 меняет свет по инструкции («soft window light from the left, keep everything else»). Авторы графов https://civitai.com/models/2293278 (Tfeed) и https://civitai.com/models/2309067 (shadowsii) пишут, что LoRA не нужна; сам не проверял. Оба графа — реклама облачного сервиса, брать только идею: в sepia это пресет в «Смене стиля».
- «Свет с образца» (портрет + картинка с нужным светом): шаблоны `templates-portrait_light_migration.json` и `image_qwen_image_edit_2509_relight.json` **есть**. **Нет** LoRA `Qwen-Image-Edit-2509-Light-Migration` и `...-Relight`, по 236 МБ (Comfy-Org/Qwen-Image-Edit, `split_files/loras`) **[API]**. Они сделаны под версию 2509; заработают ли на 2511 — не проверено.

---

## 3. Не открылось без входа

Поиск и карточки через API Civitai отдаются без входа (`civitai.com/api/v1/...`). Не отдались **файлы графов** — запрос уходит на `auth.civitai.com/login`. Обходить не стал. Что открыть в браузере и скачать руками:

- https://civitai.com/api/download/models/3462900 — LC Relay VSR V3.0.2 (модель 3043472)
- https://civitai.com/api/download/models/3395535 — RTX Batch Upscaler v1.1 (модель 2990614)
- https://civitai.com/api/download/models/2516693 — Boba's MMAudio, Comfy Core (модель 2232840)
- https://civitai.com/api/download/models/2201372 — Wan 2.2 5B Latent Video Upscaler v3.0 (модель 1906090)
- https://civitai.com/api/download/models/2128282 — Wan 2.2 low-noise upscale video (модель 1880178)
- https://civitai.com/api/download/models/2382976 — Friendly FLASHVSR v1.3 (модель 2089506)

Без входа скачался только https://civitai.com/api/download/models/2540957 (Qwen Segment Inpaint).

Страницы моделей в браузерном виде я не открывал — читал те же карточки через API; картинки-примеры и комментарии не видел.

Не открылись по другим причинам:
- https://comfyui-wiki.com/en/news/2026-10-29-relayvsr-x2 и https://comfyui-wiki.com/en/news/2026-11-26-kandinsky-sr-2 — инструмент чтения отказался открывать домен;
- https://artokun.mintlify.app/blog/video-upscale-comfyui — ошибка 404.

---

## 4. Чего не нашёл и в чём не уверен

- **Ничего не запускал.** Все цифры памяти и времени — чужие, почти все с RTX 4090/5090 или A100. Для 5060 Ti есть один замер RelayVSR на «карте 16 ГБ» без названия модели.
- **RTX VSR на вашей сборке**: нода грузится, но README требует CUDA 13.0, у вас 12.8. Заработает ли апскейл — покажет только прогон.
- **Мерцание**: независимого сравнения RTX VSR, RelayVSR, SeedVR2 и ESRGAN одной метрикой нет. Цифры из двух блогов считаны иначе, чем в notes.md.
- **RelayVSR на 1504×1120 при 60 к/с** никто не мерил; всплеск раз в 15 кадров при 60 к/с — четыре раза в секунду, может оказаться заметнее.
- **FlashVSR через обёртку Kijai на 16 ГБ**: замеров не нашёл.
- **Wan low-noise доводка на 16 ГБ для 1080p**: рабочих замеров нет. Мысль использовать лежащий на диске I2V low-noise вместо T2V — моя догадка.
- **DaSiWa без LoRA за 4 шага** — по карточке автора. Про SmoothMix I2V знаю только, что у T2V-версии ускорение встроено.
- **Krea 2 PN со Style Reference LoRA** и **LoRA света от 2509 на 2511** — совместимость не проверена.
- **ReActor**: не проверял путь к `inswapper_128.onnx` (в `nodes.py` заведена ещё папка `models/reactor`).
- **Размеры и лицензии, взятые не из API**: SAM 3.1 (1,7 ГБ по данным шаблона), Wan Animate 2 (25,7 ГБ по данным шаблона), LoRA ракурсов (лицензия), PiD («other»).
- **Что не включил и почему**:
  - Kandinsky Video SR 2.0 — в официальной таблице пик 21,9–25,8 ГБ, автор порта сам советует для видео другое;
  - графы под MiniMax H3, Qwen Image 2.1, Z-Image, LTX-2.5, SCAIL-2 — моделей на диске нет, это десятки гигабайт;
  - Flux.2 Klein 9B — GGUF лежит, но без энкодера `qwen_3_8b` (6,8–8,7 ГБ) и `flux2-vae` (336 МБ) не запустится; графы под него: https://civitai.com/models/2359912, https://civitai.com/models/2611838;
  - большие «комбайны» Krea 2 (lonecatone23 2726952 и 2903736, DemonAlone 2735869) — сотни нод и свои пакеты нод, в действие «дал файл → получил результат» не превращаются; у последней версии 2726952 отметка проверки «pickle: Error»;
  - разделение голоса и музыки (`audio-separation-nodes-comfyui`) — граф на диске, но веса нода докачивает сама при первом запуске, размер не смотрел;
  - JoyCaption (`tools/JoyCaption.json`) — модели GGUF есть, а нод `JC_GGUF_adv` в `custom_nodes` нет. Это к идее «Описать картинку» из notes.md.
- Проверял наличие нод поиском имени класса в исходниках, а не по живому `/object_info`: нода может быть в коде и всё же не загрузиться.
