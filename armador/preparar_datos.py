"""Prepara los CSV del armador para publicarlos SIN datos internos.

Uso:  python armador/preparar_datos.py "C:/ruta/a/la/carpeta/con/los/csv"

Lee los CSV exportados del Excel (en una carpeta FUERA de este repositorio) y escribe en
armador/data/ solo las columnas que la app necesita. Nunca copia valor_hora ni los nombres de docentes, y cambia el
código de cada docente por un número sin significado (d1, d2, ...).
"""
import csv
import sys
from pathlib import Path

COLUMNAS = {
    "slots": ["dia", "hora", "aula", "correlativo", "cod_docente", "modalidad"],
    "grupos": ["carrera", "ciclo", "correlativo", "materia", "nombre_materia", "seccion", "grupo",
               "cod_docente",
               "h_lunes", "h_martes", "h_miercoles", "h_jueves", "h_viernes", "h_sabado"],
    "cupos": ["Materia", "Cupo \u2212 demanda", "Cobertura"],
    "asignaturas_arq": ["CODIGO", "ASIGNATURA", "CICLO"],
    "asignaturas_ari": ["CODIGO", "ASIGNATURA", "CICLO"],
}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    origen = Path(sys.argv[1]).resolve()
    destino = Path(__file__).resolve().parent / "data"
    if destino.parent.parent in [origen, *origen.parents]:
        sys.exit("La carpeta de origen debe estar fuera del repositorio.")
    claves, salida = {}, {}
    for nombre, columnas in COLUMNAS.items():
        with open(origen / f"{nombre}.csv", encoding="utf-8-sig", newline="") as f:
            lector = csv.DictReader(f)
            lector.fieldnames = [c.strip() for c in lector.fieldnames]
            faltan = [c for c in columnas if c not in lector.fieldnames]
            if faltan:
                sys.exit(f"{nombre}.csv: faltan las columnas {faltan}")
            filas = [{c: fila[c] for c in columnas} for fila in lector if any(fila.values())]
        for fila in filas:
            if fila.get("cod_docente"):
                fila["cod_docente"] = claves.setdefault(fila["cod_docente"], f"d{len(claves) + 1}")
        salida[nombre] = filas
    destino.mkdir(exist_ok=True)
    for nombre, filas in salida.items():
        with open(destino / f"{nombre}.csv", "w", encoding="utf-8", newline="") as f:
            escritor = csv.DictWriter(f, COLUMNAS[nombre], lineterminator="\n")
            escritor.writeheader()
            escritor.writerows(filas)
        print(f"{nombre}.csv: {len(filas)} filas")


main()
