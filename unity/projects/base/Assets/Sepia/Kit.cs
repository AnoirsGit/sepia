using System;
using UnityEngine;

namespace Sepia
{
    /// <summary>Мелочи, из которых сцены собираются кодом.</summary>
    public static class Kit
    {
        public static Shader Need(string name) => Shader.Find(name) ?? throw new Exception($"нет шейдера {name}");

        public static Material Lit(Color color, float smoothness = .15f)
        {
            var m = new Material(Need("Universal Render Pipeline/Lit"));
            m.SetColor("_BaseColor", color); m.SetFloat("_Smoothness", smoothness);
            return m;
        }

        public static Transform Prim(PrimitiveType type, string name, Transform parent, Vector3 pos, Vector3 scale, Material mat)
        {
            var go = GameObject.CreatePrimitive(type);
            go.name = name; go.transform.SetParent(parent, false);
            go.transform.localPosition = pos; go.transform.localScale = scale;
            go.GetComponent<Renderer>().sharedMaterial = mat;
            UnityEngine.Object.DestroyImmediate(go.GetComponent<Collider>());      // физика живёт в Bake, в кадре её нет
            return go.transform;
        }

        /// <summary>Вертикальный угол камеры по горизонтальному: в 16:9 и 9:16 в кадр по ширине входит одно и то же.</summary>
        public static float Fov(float horizontal, int width, int height) =>
            2 * Mathf.Atan(Mathf.Tan(horizontal * Mathf.Deg2Rad / 2) * height / width) * Mathf.Rad2Deg;
    }
}
