using System;
using System.Collections.Generic;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Sepia
{
    /// <summary>Записанный прогон физики: место и поворот каждого тела на каждом шаге. Кадр читает его по номеру, можно дробному.</summary>
    public sealed class Track
    {
        readonly int bodies; readonly List<(Vector3 p, Quaternion q)> data;
        internal Track(int bodies, List<(Vector3, Quaternion)> data) { this.bodies = bodies; this.data = data; }

        public void Get(float frame, int body, out Vector3 p, out Quaternion q)
        {
            int last = data.Count / bodies - 1;
            float x = Mathf.Clamp(frame * Bake.PerFrame, 0, last); int i = Mathf.Min((int)x, last - 1);
            var a = data[i * bodies + body]; var b = data[(i + 1) * bodies + body];
            p = Vector3.Lerp(a.p, b.p, x - i); q = Quaternion.Slerp(a.q, b.q, x - i);
        }
    }

    /// <summary>
    /// Физика заранее. Живая физика помнит прошлый кадр, и снятый отдельно кадр не совпал бы со снятым подряд. Поэтому прогон считается
    /// один раз при сборке сцены, с постоянным шагом и в своём мире: в общем итог зависел бы от того, что в нём считали раньше.
    /// </summary>
    public sealed class Bake
    {
        public const int PerFrame = 8;      // 240 шагов в секунду
        readonly Scene stage;
        Bake(Scene s) => stage = s;

        /// <summary>build расставляет формы и возвращает тела; порядок тел — тот, в котором их прочтёт сцена.</summary>
        public static Track Run(int frames, Func<Bake, Rigidbody[]> build)
        {
            var mode = Physics.simulationMode; Physics.simulationMode = SimulationMode.Script;
            var scene = EditorSceneManager.NewPreviewScene();
            try
            {
                var all = build(new Bake(scene)); var data = new List<(Vector3, Quaternion)>();
                Physics.SyncTransforms();
                for (int s = 0; s <= frames * PerFrame; s++)
                {
                    if (s > 0) scene.GetPhysicsScene().Simulate(1f / (Shot.Fps * PerFrame));
                    foreach (var b in all) data.Add((b.position, b.rotation));
                }
                return new Track(all.Length, data);
            }
            finally { EditorSceneManager.ClosePreviewScene(scene); Physics.simulationMode = mode; }
        }

        /// <summary>Неподвижный ящик: пол, стена, опора.</summary>
        public GameObject Box(string name, Vector3 pos, Quaternion rot, Vector3 size, float friction = .5f, float bounce = .1f)
        {
            var go = new GameObject(name); SceneManager.MoveGameObjectToScene(go, stage); go.transform.SetPositionAndRotation(pos, rot);
            var c = go.AddComponent<BoxCollider>(); c.size = size;
            c.sharedMaterial = new PhysicsMaterial(name) { staticFriction = friction, dynamicFriction = friction, bounciness = bounce };
            return go;
        }

        /// <summary>Тело-ящик с массой.</summary>
        public Rigidbody Body(string name, Vector3 pos, Quaternion rot, Vector3 size, float mass, float friction = .5f, float bounce = .1f)
        {
            var r = Box(name, pos, rot, size, friction, bounce).AddComponent<Rigidbody>();
            r.mass = mass; r.solverIterations = 40; r.solverVelocityIterations = 12; r.collisionDetectionMode = CollisionDetectionMode.ContinuousSpeculative;
            return r;
        }
    }
}
