using UnityEngine;

namespace Sepia
{
    /// <summary>
    /// Сцена, у которой кадр — функция номера: его можно снять отдельно, в любом порядке и второй раз таким же. Правила:
    ///  * всё состояние кадра ставится в <see cref="Apply"/> из времени t; от кадра к кадру ничего не копится;
    ///  * Time.time, Time.deltaTime и шейдерное _Time не использовать — для шейдеров есть глобальное _ShotTime;
    ///  * случайность — только от постоянного зерна; у частиц useAutoRandomSeed = false (съёмка это проверяет);
    ///  * физику считают заранее, в <see cref="Bake"/>, и читают готовую по номеру кадра.
    /// В описании сцену зовут именем класса: "shot": "Cube".
    /// </summary>
    public abstract class Shot
    {
        /// <summary>Как у движка film: клип встаёт в ролик кадр в кадр.</summary>
        public const int Fps = 30;
        public Camera Cam { get; protected set; }
        /// <summary>Сколько кадров в сцене. Читается после Build, поэтому может зависеть от Values.</summary>
        public abstract int Length { get; }
        /// <summary>Построить сцену. Зовётся один раз; камеру положить в Cam. По размеру видно формат: лёжа или стоя.</summary>
        public abstract void Build(int width, int height);
        /// <summary>Поставить сцену на момент t (секунды). Смаз зовёт это с дробными t внутри одного кадра.</summary>
        public abstract void Apply(double t, int frame);
    }
}
