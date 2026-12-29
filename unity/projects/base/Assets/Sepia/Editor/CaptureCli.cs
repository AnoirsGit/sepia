using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;
using Debug = UnityEngine.Debug;

namespace Sepia.EditorTools
{
    /// <summary>
    /// Съёмка кадров без окна: камера → RenderTexture → PNG. Зовёт её unity/src/editor.ts:
    ///   -executeMethod Sepia.EditorTools.CaptureCli.Run -out папка -shot Cube [-frames 0-59] [-size 1920x1080] [-ss 2] [-msaa 8] [-sub 1] [-shutter 0.5] [-values файл]
    /// Итог — папка/capture.json; коды выхода: 0 — всё снято, 3 — ошибка, 20 — видеокарты нет или рисует процессор.
    /// </summary>
    public static class CaptureCli
    {
        [Serializable]
        sealed class Report
        {
            public string status, message, unity, device, deviceName, shot, size;
            public int fps, first, last, done, ss, msaa, sub;
            public double buildSeconds, warmSeconds, loopSeconds, secondsPerFrame, startupSeconds;
        }

        const int Encoders = 4;      // столько кадров кодируется сразу; больше в памяти не копится

        static string Arg(string name, string def = null)
        {
            var a = Environment.GetCommandLineArgs(); int i = Array.IndexOf(a, "-" + name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : def;
        }
        static int Int(string name, int def, int min, int max)
        {
            int v = int.Parse(Arg(name, def.ToString(CultureInfo.InvariantCulture)), CultureInfo.InvariantCulture);
            return v >= min && v <= max ? v : throw new Exception($"-{name}: {min}…{max}");
        }
        static void Say(string s) => Debug.LogFormat(LogType.Log, LogOption.NoStacktrace, null, "SEPIA {0}", s);

        public static void Run()
        {
            var r = new Report { status = "ok", unity = Application.unityVersion, fps = Shot.Fps, startupSeconds = EditorApplication.timeSinceStartup };
            int code = 0; string outDir = Arg("out");
            try
            {
                if (string.IsNullOrEmpty(outDir)) throw new Exception("не задана папка: -out");
                Directory.CreateDirectory(outDir);
                r.device = SystemInfo.graphicsDeviceType.ToString(); r.deviceName = SystemInfo.graphicsDeviceName;
                Say($"карта: {r.device} · {r.deviceName}");
                // Без экрана или драйвера Unity молча берёт пустое устройство либо рисует процессором: кадры вышли бы пустыми или через час.
                bool soft = new[] { "llvmpipe", "lavapipe", "softpipe", "swiftshader" }.Any(x => r.deviceName.IndexOf(x, StringComparison.OrdinalIgnoreCase) >= 0);
                if (SystemInfo.graphicsDeviceType == GraphicsDeviceType.Null || soft) { r.status = "no-gpu"; r.message = $"видеокарты нет: {r.device}, «{r.deviceName}»"; code = 20; }
                else Capture(r, outDir);
            }
            catch (Exception e) { r.status = "error"; r.message = e.Message; Debug.LogException(e); code = 3; }
            if (!string.IsNullOrEmpty(outDir) && Directory.Exists(outDir)) File.WriteAllText(Path.Combine(outDir, "capture.json"), JsonUtility.ToJson(r, true));
            EditorApplication.Exit(code);
        }

        static void Capture(Report r, string outDir)
        {
            string name = Arg("shot") ?? throw new Exception("не задана сцена: -shot");
            var wh = Arg("size", "1920x1080").Split('x').Select(int.Parse).ToArray(); int w = wh[0], h = wh[1];
            r.shot = name; r.size = $"{w}x{h}"; r.ss = Int("ss", 2, 1, 2); r.msaa = Int("msaa", 8, 1, 8); r.sub = Int("sub", 1, 1, 64);
            float shutter = float.Parse(Arg("shutter", "0.5"), CultureInfo.InvariantCulture);
            if (!GraphicsSettings.currentRenderPipeline) throw new Exception("в проекте не назначен URP: node unity/src/cli.ts setup --project <имя>");
            ShaderUtil.allowAsyncCompilation = false;      // иначе первые кадры выходят с голубыми заглушками вместо материалов

            // --- сцена ---
            var types = TypeCache.GetTypesDerivedFrom<Shot>().Where(t => !t.IsAbstract).ToArray();
            var type = types.FirstOrDefault(t => t.Name == name) ?? throw new Exception($"сцены «{name}» нет; есть: {string.Join(", ", types.Select(t => t.Name).OrderBy(x => x))}");
            var clock = Stopwatch.StartNew();
            Values.Load(Arg("values"));
            EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            UnityEngine.Random.InitState(1);
            var shot = (Shot)Activator.CreateInstance(type); shot.Build(w, h);
            if (!shot.Cam) throw new Exception("сцена не создала камеру: положите её в Cam");
            _ = shot.Length; shot.Apply(0, 0);      // значения можно читать и здесь; пробный кадр следа не оставит — сцена ничего не копит
            Check(shot);
            r.buildSeconds = clock.Elapsed.TotalSeconds;
            var span = Arg("frames")?.Split('-').Select(int.Parse).ToArray() ?? new[] { 0, shot.Length - 1 };
            r.first = span[0]; r.last = span[^1];
            if (r.first < 0 || r.last < r.first || r.last >= shot.Length) throw new Exception($"кадры {r.first}-{r.last}: в сцене 0-{shot.Length - 1}");
            int total = r.last - r.first + 1;

            // --- текстуры: кадр с запасом → сумма подкадров (линейная, float) → выход sRGB 8 бит ---
            var frame = new RenderTexture(new RenderTextureDescriptor(w * r.ss, h * r.ss, GraphicsFormat.R8G8B8A8_SRGB, SystemInfo.GetGraphicsFormat(DefaultFormat.DepthStencil)) { msaaSamples = r.msaa });
            var sum = new RenderTexture(new RenderTextureDescriptor(w * r.ss, h * r.ss, GraphicsFormat.R32G32B32A32_SFloat, GraphicsFormat.None)) { filterMode = FilterMode.Bilinear };
            var last = new RenderTexture(new RenderTextureDescriptor(w, h, GraphicsFormat.R8G8B8A8_SRGB, GraphicsFormat.None));
            foreach (var t in new[] { frame, sum, last }) if (!t.Create()) throw new Exception("не создалась текстура кадра: не хватает памяти карты?");
            var tex = new Texture2D(w, h, TextureFormat.RGB24, false, false);
            var acc = new Material(Kit.Need("Hidden/Sepia/Accumulate"));
            var cam = shot.Cam; cam.targetTexture = frame; cam.allowMSAA = r.msaa > 1; cam.enabled = false;

            void Shoot(int f)
            {
                RenderTexture.active = sum; GL.Clear(false, true, Color.clear);
                acc.SetFloat("_Weight", 1f / r.sub);
                for (int k = 0; k < r.sub; k++)
                {
                    // затвор открыт вокруг номера кадра: без смаза — ровно t = f / Fps
                    double t = Math.Max(0, (f + (r.sub == 1 ? 0 : ((k + .5) / r.sub - .5) * shutter)) / Shot.Fps);
                    UnityEngine.Random.InitState(unchecked(f * 7919 + 17));
                    Shader.SetGlobalFloat("_ShotTime", (float)t); shot.Apply(t, f);
                    cam.Render();
                    Graphics.Blit(frame, sum, acc, 0);
                }
                Graphics.Blit(sum, last, acc, 1);
                RenderTexture.active = last; tex.ReadPixels(new Rect(0, 0, w, h), 0, 0, false); RenderTexture.active = null;
            }

            // --- прогрев: первый кадр в никуда, пока шейдеры не собраны ---
            clock.Restart();
            for (int i = 0; i < 20; i++) { Shoot(r.first); if (i >= 1 && !ShaderUtil.anythingCompiling) break; }
            r.warmSeconds = clock.Elapsed.TotalSeconds;

            // --- съёмка ---
            using var slots = new SemaphoreSlim(Encoders); var jobs = new List<Task>(); Exception bad = null;
            clock.Restart();
            for (int f = r.first; f <= r.last; f++)
            {
                Shoot(f); var raw = tex.GetRawTextureData(); slots.Wait();
                if (bad != null) { slots.Release(); break; }
                string path = Path.Combine(outDir, $"f{f:00000}.png");
                jobs.Add(Task.Run(() =>
                {
                    try { File.WriteAllBytes(path, ImageConversion.EncodeArrayToPNG(raw, GraphicsFormat.R8G8B8_SRGB, (uint)w, (uint)h)); }
                    catch (Exception e) { bad = e; }
                    finally { slots.Release(); }
                }));
                if (++r.done % 30 == 0 || r.done == total) Say($"кадров {r.done} из {total}, {clock.Elapsed.TotalSeconds / r.done:0.00} с на кадр");
            }
            Task.WaitAll(jobs.ToArray());
            if (bad != null) throw new Exception("кадр не записан: " + bad.Message);
            r.loopSeconds = clock.Elapsed.TotalSeconds; r.secondsPerFrame = r.loopSeconds / total;
        }

        /// <summary>То, что тихо ломает повторяемость, — ошибка до съёмки.</summary>
        static void Check(Shot shot)
        {
            var odd = Values.Unused();
            if (odd.Count > 0) throw new Exception($"values: сцена не знает {string.Join(", ", odd)}");
            foreach (var p in UnityEngine.Object.FindObjectsByType<ParticleSystem>(FindObjectsInactive.Include))
                if (p.useAutoRandomSeed) throw new Exception($"частицы «{p.name}»: случайное зерно, нужно useAutoRandomSeed = false");
            var extra = shot.Cam.GetComponent<UnityEngine.Rendering.Universal.UniversalAdditionalCameraData>();
            if (extra && extra.antialiasing == UnityEngine.Rendering.Universal.AntialiasingMode.TemporalAntiAliasing) throw new Exception("включено TAA: кадр станет зависеть от прошлых");
        }
    }
}
