using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using UnityEngine;

namespace Sepia
{
    /// <summary>Значения из описания ("values": { "drop": 1.6, "color": "#8a93a0" }): сцена та же, а числа и цвета приходят с заказом.
    /// Файл — строки «имя=значение», пишет его съёмка. Значение, которого сцена не прочла, — ошибка: иначе опечатка молча ничего бы не изменила.</summary>
    public static class Values
    {
        static readonly Dictionary<string, string> all = new();
        static readonly HashSet<string> used = new();

        public static void Load(string path)
        {
            all.Clear(); used.Clear();
            if (string.IsNullOrEmpty(path)) return;
            foreach (var line in File.ReadAllLines(path)) { int i = line.IndexOf('='); if (i > 0) all[line[..i]] = line[(i + 1)..]; }
        }

        public static string Text(string name, string def) { used.Add(name); return all.TryGetValue(name, out var v) ? v : def; }

        public static float Num(string name, float def)
        {
            var v = Text(name, null);
            if (v == null) return def;
            return float.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var x) ? x : throw new Exception($"values.{name}: «{v}» — не число");
        }

        public static Color Color(string name, string def)
        {
            var v = Text(name, def);
            return ColorUtility.TryParseHtmlString(v, out var c) ? c : throw new Exception($"values.{name}: «{v}» — не цвет, нужно #rrggbb");
        }

        /// <summary>Имена из описания, о которых сцена не спросила.</summary>
        public static List<string> Unused() { var l = new List<string>(); foreach (var k in all.Keys) if (!used.Contains(k)) l.Add(k); return l; }
    }
}
