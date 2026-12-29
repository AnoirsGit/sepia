using Sepia;
using UnityEngine;
using UnityEngine.Rendering;

/// <summary>Пробная сцена: серый пол, падает куб, камера подъезжает. Показывает всё, что нужно своей: свет, предметы, физику заранее, значения из описания.</summary>
public sealed class Cube : Shot
{
    public override int Length => 60;
    const float Size = .5f;
    Transform cube; Track fall;

    public override void Build(int width, int height)
    {
        RenderSettings.skybox = null; RenderSettings.fog = false;
        RenderSettings.ambientMode = AmbientMode.Flat; RenderSettings.ambientLight = new Color(.45f, .47f, .5f);
        RenderSettings.defaultReflectionMode = DefaultReflectionMode.Custom; RenderSettings.reflectionIntensity = 0;
        var sun = new GameObject("Sun").AddComponent<Light>();
        sun.type = LightType.Directional; sun.transform.rotation = Quaternion.Euler(42, -35, 0); sun.intensity = 1.3f; sun.shadows = LightShadows.Soft;

        Cam = new GameObject("Camera").AddComponent<Camera>();
        Cam.clearFlags = CameraClearFlags.SolidColor; Cam.backgroundColor = new Color(.62f, .64f, .67f);
        Cam.nearClipPlane = .1f; Cam.farClipPlane = 60; Cam.fieldOfView = Kit.Fov(width > height ? 46 : 32, width, height);

        var root = new GameObject("World").transform;
        Kit.Prim(PrimitiveType.Cube, "Floor", root, new Vector3(0, -.05f, 0), new Vector3(40, .1f, 40), Kit.Lit(new Color(.5f, .52f, .55f)));
        cube = Kit.Prim(PrimitiveType.Cube, "Cube", root, default, Vector3.one * Size, Kit.Lit(Values.Color("color", "#8a93a0")));

        float drop = Values.Num("drop", 1.6f);
        fall = Bake.Run(Length, b =>
        {
            b.Box("floor", new Vector3(0, -.5f, 0), Quaternion.identity, new Vector3(40, 1, 40));
            return new[] { b.Body("cube", new Vector3(0, drop, 0), Quaternion.Euler(20, 30, 12), Vector3.one * Size, 1) };
        });
    }

    public override void Apply(double t, int frame)
    {
        float s = (float)t, u = Mathf.Clamp01(s * Fps / Length);
        fall.Get(s * Fps, 0, out var p, out var q); cube.SetPositionAndRotation(p, q);
        var at = new Vector3(Mathf.Lerp(-.9f, .5f, u), 1.25f, Mathf.Lerp(-4.2f, -3.3f, u));
        Cam.transform.SetPositionAndRotation(at, Quaternion.LookRotation(new Vector3(0, .5f, 0) - at));
    }
}
