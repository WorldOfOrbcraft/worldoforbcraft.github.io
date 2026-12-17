import hashlib, io, json, pathlib, zipfile
import shapefile
from shapely.geometry import shape, mapping

root = pathlib.Path(__file__).resolve().parents[1]
cache = root / '.local/geography'
out = root / 'assets/geography'
out.mkdir(parents=True, exist_ok=True)
layers = {'countries':'admin_0_boundary_lines_land', 'coasts':'coastline', 'rivers':'rivers_lake_centerlines', 'lakes':'lakes'}
def reader(name):
    base = 'ne_10m_' + name
    z = zipfile.ZipFile(cache / (base + '.zip'))
    return shapefile.Reader(**{ext:io.BytesIO(z.read(base+'.'+ext)) for ext in ('shp','shx','dbf')}, encoding='utf-8')
def save(name, obj):
    (out / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(',',':')), encoding='utf-8')
cities=[]
for row in reader('populated_places').iterShapeRecords():
    p=row.record.as_dict(); lon,lat=row.shape.points[0]
    cities.append(dict(id=str(p['NE_ID']),name=p['NAME_EN'] or p['NAME'],zh=p['NAME_ZH'] or p['NAME_EN'] or p['NAME'],lon=round(lon,5),lat=round(lat,5),pop=int(p['POP_MAX'] or 0),country=p['ADM0NAME'],capital=bool(p['ADM0CAP'])))
save('cities.json',cities)
for dest, name in layers.items():
    features=[]
    for row in reader(name).iterShapeRecords():
        geom=shape(row.shape.__geo_interface__).simplify(0.01, preserve_topology=True)
        features.append(dict(type='Feature',properties={},geometry=mapping(geom)))
    save(dest+'.geojson',dict(type='FeatureCollection',features=features))
    print(dest,len(features))
print('cities',len(cities))
for path in sorted(cache.glob('*.zip')): print(path.name,hashlib.sha256(path.read_bytes()).hexdigest())
