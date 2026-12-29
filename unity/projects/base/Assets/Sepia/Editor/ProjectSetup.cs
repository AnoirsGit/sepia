using System;
using System.IO;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Sepia.EditorTools
{
    /// <summary>Настройки проекта кодом: URP, линейный цвет, Vulkan. Зовёт их только `node unity/src/cli.ts setup` — съёмка чужой проект не меняет.
    /// Повторный запуск ничего не портит. Свои настройки URP важнее: есть назначенный рендер — остаётся он.</summary>
    public static class ProjectSetup
    {
        const string Dir = "Assets/Settings", AssetPath = Dir + "/URP.asset", RendererPath = Dir + "/URP-Renderer.asset";

        public static void Apply()
        {
            try { Do(); Debug.LogFormat(LogType.Log, LogOption.NoStacktrace, null, "SEPIA настройка: готово"); EditorApplication.Exit(0); }
            catch (Exception e) { Debug.LogException(e); Debug.LogFormat(LogType.Log, LogOption.NoStacktrace, null, "SEPIA настройка: {0}", e.Message); EditorApplication.Exit(3); }
        }

        static void Do()
        {
            if (!GraphicsSettings.defaultRenderPipeline)
            {
                Directory.CreateDirectory(Dir); AssetDatabase.Refresh();
                var renderer = AssetDatabase.LoadAssetAtPath<UniversalRendererData>(RendererPath);
                if (!renderer) { renderer = ScriptableObject.CreateInstance<UniversalRendererData>(); AssetDatabase.CreateAsset(renderer, RendererPath); }
                renderer.postProcessData = AssetDatabase.LoadAssetAtPath<PostProcessData>("Packages/com.unity.render-pipelines.universal/Runtime/Data/PostProcessData.asset");
                EditorUtility.SetDirty(renderer);
                var urp = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>(AssetPath);
                if (!urp) { urp = UniversalRenderPipelineAsset.Create(renderer); AssetDatabase.CreateAsset(urp, AssetPath); }
                urp.supportsHDR = true; urp.shadowDistance = 30; urp.shadowCascadeCount = 4; urp.mainLightShadowmapResolution = 4096;
                var so = new SerializedObject(urp);
                Set(so, "m_MainLightShadowsSupported", 1); Set(so, "m_SoftShadowsSupported", 1); Set(so, "m_SoftShadowQuality", 3); Set(so, "m_AdditionalLightShadowsSupported", 1);
                so.ApplyModifiedPropertiesWithoutUndo(); EditorUtility.SetDirty(urp);
                GraphicsSettings.defaultRenderPipeline = urp;
            }
            PlayerSettings.colorSpace = ColorSpace.Linear;
            PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.StandaloneLinux64, false);
            PlayerSettings.SetGraphicsAPIs(BuildTarget.StandaloneLinux64, new[] { GraphicsDeviceType.Vulkan });
            EditorSettings.serializationMode = SerializationMode.ForceText;
            AssetDatabase.SaveAssets();
        }

        static void Set(SerializedObject so, string name, int value)
        {
            var p = so.FindProperty(name);
            if (p == null) throw new Exception($"в URP нет поля {name}: другая версия пакета");
            if (p.propertyType == SerializedPropertyType.Boolean) p.boolValue = value != 0; else p.intValue = value;
        }
    }
}
