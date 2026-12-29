// Сложение подкадров смаза и сведение запаса разрешения. Проход 0 — прибавить источник с весом _Weight; проход 1 — переписать в выход.
Shader "Hidden/Sepia/Accumulate"
{
    Properties { _MainTex ("", 2D) = "black" {} _Weight ("", Float) = 1 }
    SubShader
    {
        Cull Off ZWrite Off ZTest Always
        HLSLINCLUDE
        #include "UnityCG.cginc"
        sampler2D _MainTex; float _Weight;
        float4 add(v2f_img i) : SV_Target { return tex2D(_MainTex, i.uv) * _Weight; }
        float4 copy(v2f_img i) : SV_Target { return float4(tex2D(_MainTex, i.uv).rgb, 1); }
        ENDHLSL
        Pass { Blend One One  HLSLPROGRAM
            #pragma vertex vert_img
            #pragma fragment add
            ENDHLSL }
        Pass { Blend Off  HLSLPROGRAM
            #pragma vertex vert_img
            #pragma fragment copy
            ENDHLSL }
    }
}
