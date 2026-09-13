"""Allowlisted geometry worker. Input/output paths are created by the BuildKit service.
Never execute model-provided code or load .blend files. Coordinates are BuildKit Y-up;
Blender is used as a geometry library, with Y-up conversion only at import/export.
"""
import bpy, bmesh, json, sys, math, uuid, base64
import numpy as np
from pathlib import Path
from mathutils import Vector, Matrix
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.dont_write_bytecode = True
from mesh_studio_contact import analyze as analyze_contact

MAX_TRIANGLES = 20000
warnings=[]
def linear(value):return value/12.92 if value<=.04045 else ((value+.055)/1.055)**2.4
def srgb(value):return value*12.92 if value<=.0031308 else 1.055*value**(1/2.4)-.055

def identity(obj):
    return {'id':uuid.uuid4().hex,'name':obj.name,'reference':False,'locked':False,'visible':True,
            'position':list(obj.location),'rotation':list(obj.rotation_euler),'scale':list(obj.scale),
            'seams':[],'protectedVertices':[],'groups':{},'modifiers':[],'materials':[],
            'intentionalOpen':False,'intentionalDetached':False,'uvStale':False,'collision':'none'}

def portable_texture(channel,image,item):
    # Roblox's GLB importer can discard scalar material factors. Bake them into
    # texture pixels on the export copy, never into the editable source document.
    if image is None:image=bpy.data.images.new('Material constant',width=2,height=2,alpha=True)
    image.colorspace_settings.name='Non-Color'
    pixels=np.ones((image.size[0]*image.size[1],4),dtype=np.float32)
    if channel in item.get('maps',{}):image.pixels.foreach_get(pixels.ravel())
    if channel=='color':
        tint=np.array([linear(int(item['color'][i:i+2],16)/255) for i in (1,3,5)])
        rgb=pixels[:,:3];rgb=np.where(rgb<=.04045,rgb/12.92,((rgb+.055)/1.055)**2.4)*tint
        pixels[:,:3]=np.where(rgb<=.0031308,rgb*12.92,1.055*rgb**(1/2.4)-.055)
        pixels[:,3]*=item['opacity']
    else:
        scalar=pixels[:,1 if channel=='roughness' else 2]*item[channel]
        pixels[:,:3]=scalar[:,None]
    image.pixels.foreach_set(pixels.ravel())
    filename=jobdir/(uuid.uuid4().hex+'.png');image.filepath_raw=str(filename);image.file_format='PNG';image.save()
    bpy.data.images.remove(image)
    image=bpy.data.images.load(str(filename));image.pack()
    if channel!='color':image.colorspace_settings.name='Non-Color'
    return image

def load_object(data,portable=False):
    mesh=bpy.data.meshes.new(data['name']); ids={v['id']:i for i,v in enumerate(data['vertices'])}
    mesh.from_pydata([v['co'] for v in data['vertices']],[],[[ids[v] for v in f['vertices']] for f in data['faces']]);mesh.update()
    obj=bpy.data.objects.new(data['id'],mesh);bpy.context.collection.objects.link(obj)
    # Three's intrinsic XYZ Euler equals Blender's ZYX application order.
    obj.rotation_mode='ZYX';obj.location=data['position'];obj.rotation_euler=data['rotation'];obj.scale=data['scale']
    vl=mesh.attributes.new('bk_vertex','INT','POINT');fl=mesh.attributes.new('bk_face','INT','FACE')
    for dst,src in zip(vl.data,data['vertices']):dst.value=src['id']
    for dst,src in zip(fl.data,data['faces']):dst.value=src['id']
    uv=mesh.uv_layers.new(name='UVMap')
    for poly,face in zip(mesh.polygons,data['faces']):
        poly.material_index=face.get('material',0);poly.use_smooth=face.get('smooth',False)
        for li,coord in zip(poly.loop_indices,face.get('uv',[[0,0]]*len(poly.vertices))):uv.data[li].uv=coord
    seams={tuple(sorted(e)) for e in data.get('seams',[])}
    for edge in mesh.edges:edge.use_seam=tuple(sorted(data['vertices'][i]['id'] for i in edge.vertices)) in seams
    materials=data.get('materials',[])
    if portable and not materials:materials=[{'name':'Default','color':'#9babc0','opacity':1,'roughness':.6,'metalness':0,'maps':{}}]
    for item in materials:
        mat=bpy.data.materials.new(item['name']);mat.use_nodes=True
        bsdf=mat.node_tree.nodes.get('Principled BSDF');color=item['color'].lstrip('#')
        tint=tuple(linear(int(color[i:i+2],16)/255) for i in (0,2,4))+(item['opacity'],)
        bsdf.inputs['Base Color'].default_value=tint;bsdf.inputs['Alpha'].default_value=item['opacity']
        bsdf.inputs['Roughness'].default_value=item['roughness'];bsdf.inputs['Metallic'].default_value=item['metalness']
        maps=dict(item.get('maps',{}))
        if portable:
            for channel in ('color','roughness','metalness'):maps.setdefault(channel,None)
            bsdf.inputs['Base Color'].default_value=(1,1,1,1);bsdf.inputs['Alpha'].default_value=1
            bsdf.inputs['Roughness'].default_value=1;bsdf.inputs['Metallic'].default_value=1
        for channel,png in maps.items():
            image=None
            if png:
                filename=jobdir/(uuid.uuid4().hex+'.png');filename.write_bytes(base64.b64decode(png.split(',',1)[1],validate=True))
                image=bpy.data.images.load(str(filename));image.pack()
            if portable and channel in ('color','roughness','metalness'):image=portable_texture(channel,image,item)
            if channel!='color' and channel!='emissive':image.colorspace_settings.name='Non-Color'
            tex=mat.node_tree.nodes.new('ShaderNodeTexImage');tex.image=image
            if channel=='occlusion':
                group=bpy.data.node_groups.get('glTF Material Output') or bpy.data.node_groups.new('glTF Material Output','ShaderNodeTree')
                if not any(i.name=='Occlusion' for i in group.interface.items_tree):group.interface.new_socket(name='Occlusion',in_out='INPUT',socket_type='NodeSocketFloat')
                node=mat.node_tree.nodes.new('ShaderNodeGroup');node.node_tree=group;mat.node_tree.links.new(tex.outputs['Color'],node.inputs['Occlusion']);continue
            socket={'color':'Base Color','normal':'Normal','roughness':'Roughness','metalness':'Metallic','emissive':'Emission Color'}[channel]
            output=tex.outputs['Color']
            if channel=='color' and not portable:
                multiply=mat.node_tree.nodes.new('ShaderNodeMixRGB');multiply.blend_type='MULTIPLY';multiply.inputs[0].default_value=1;multiply.inputs[2].default_value=tint;mat.node_tree.links.new(output,multiply.inputs[1]);output=multiply.outputs[0]
            if channel=='normal':
                normal=mat.node_tree.nodes.new('ShaderNodeNormalMap');mat.node_tree.links.new(output,normal.inputs['Color']);output=normal.outputs['Normal']
            mat.node_tree.links.new(output,bsdf.inputs[socket])
            if portable and channel=='color' and item['opacity']<1:mat.node_tree.links.new(tex.outputs['Alpha'],bsdf.inputs['Alpha'])
        mesh.materials.append(mat)
    return obj

def activate(obj):
    if bpy.context.object and bpy.context.object.mode!='OBJECT':bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='DESELECT');obj.select_set(True);bpy.context.view_layer.objects.active=obj

def dump_object(obj,prior=None):
    data=dict(prior or identity(obj));bm=bmesh.new();bm.from_mesh(obj.data)
    vl=bm.verts.layers.int.get('bk_vertex') or bm.verts.layers.int.new('bk_vertex')
    fl=bm.faces.layers.int.get('bk_face') or bm.faces.layers.int.new('bk_face')
    for elements,layer in [(bm.verts,vl),(bm.faces,fl)]:
        next_id=max([el[layer] for el in elements]+[0])+1;seen=set()
        for el in elements:
            if el[layer]<=0 or el[layer] in seen:el[layer]=next_id;next_id+=1
            seen.add(el[layer])
    uv=bm.loops.layers.uv.active
    data['vertices']=[{'id':v[vl],'co':list(v.co)} for v in bm.verts]
    data['faces']=[{'id':f[fl],'vertices':[v[vl] for v in f.verts], 'uv':[list(l[uv].uv) for l in f.loops] if uv else [[0,0] for _ in f.verts], 'material':f.material_index,'smooth':f.smooth} for f in bm.faces]
    data['seams']=[[v[vl] for v in e.verts] for e in bm.edges if e.seam]
    valid={v[vl] for v in bm.verts};data['protectedVertices']=[v for v in data.get('protectedVertices',[]) if v in valid]
    data['groups']={name:[v for v in group if v in valid] for name,group in data.get('groups',{}).items()}
    data.update(position=list(obj.location),rotation=list(obj.rotation_euler),scale=list(obj.scale))
    bm.to_mesh(obj.data);bm.free();return data

def add_modifier(obj,m,objects):
    kind={'mirror':'MIRROR','bevel':'BEVEL','subdivision':'SUBSURF','solidify':'SOLIDIFY','array':'ARRAY','decimate':'DECIMATE','bend':'SIMPLE_DEFORM','taper':'SIMPLE_DEFORM','boolean':'BOOLEAN'}[m['type']]
    mod=obj.modifiers.new(m['id'],kind);mod.show_viewport=m['enabled'];mod.show_render=m['enabled']
    amount=m['amount'];segments=m['segments'];axis='XYZ'.index(m['axis'])
    if kind=='MIRROR':mod.use_axis=[i==axis for i in range(3)];mod.use_clip=True
    elif kind=='BEVEL':mod.width=abs(amount);mod.segments=min(segments,8);mod.affect='EDGES'
    elif kind=='SUBSURF':mod.levels=min(segments,3);mod.render_levels=mod.levels
    elif kind=='SOLIDIFY':mod.thickness=amount
    elif kind=='ARRAY':mod.count=min(segments,32);mod.relative_offset_displace=[amount if i==axis else 0 for i in range(3)]
    elif kind=='DECIMATE':mod.ratio=max(.01,min(1,amount));mod.use_collapse_triangulate=True
    elif kind=='SIMPLE_DEFORM':mod.deform_method=m['type'].upper();mod.deform_axis=m['axis'];mod.factor=amount
    elif kind=='BOOLEAN':
        if m.get('target') not in objects or objects[m['target']]==obj:raise ValueError('Boolean requires another object')
        mod.object=objects[m['target']];mod.operation=m['mode'];mod.solver='EXACT'
    return mod

def select_elements(bm,data,selection):
    vl=bm.verts.layers.int.get('bk_vertex');fl=bm.faces.layers.int.get('bk_face')
    verts={v[vl]:v for v in bm.verts};faces={f[fl]:f for f in bm.faces}
    if not selection:return list(bm.verts),list(bm.edges),list(bm.faces)
    v_ids=selection.get('vertices',[])+data.get('groups',{}).get(selection.get('group'),[])
    f_ids=selection.get('faces',[]);pairs=selection.get('edges',[])
    if selection.get('group') and selection['group'] not in data.get('groups',{}):raise ValueError('Unknown named selection')
    if any(i not in verts for i in v_ids) or any(i not in faces for i in f_ids):raise ValueError('Stale selection IDs')
    selected_faces=[faces[i] for i in f_ids];selected_verts={verts[i] for i in v_ids}
    selected_verts.update(v for f in selected_faces for v in f.verts)
    edges={tuple(sorted(v[vl] for v in e.verts)):e for e in bm.edges}
    if any(tuple(sorted(p)) not in edges for p in pairs):raise ValueError('Stale edge selection')
    selected_edges={edges[tuple(sorted(p))] for p in pairs};selected_verts.update(v for e in selected_edges for v in e.verts)
    selected_edges.update(e for e in bm.edges if all(v in selected_verts for v in e.verts))
    return list(selected_verts),list(selected_edges),selected_faces

def operate(doc,op,objects):
    kind=op['type'];amount=op.get('amount',.1);segments=op.get('segments',1)
    if kind=='primitive':
        primitive=op.get('primitive','cube');segments=max(3,min(segments if 'segments' in op else 12,64))
        if primitive=='cube':bpy.ops.mesh.primitive_cube_add(size=2)
        elif primitive=='plane':bpy.ops.mesh.primitive_plane_add(size=2)
        elif primitive=='sphere':bpy.ops.mesh.primitive_uv_sphere_add(segments=segments,ring_count=max(3,segments//2),radius=1)
        elif primitive=='cylinder':bpy.ops.mesh.primitive_cylinder_add(vertices=segments,radius=1,depth=2)
        elif primitive=='cone':bpy.ops.mesh.primitive_cone_add(vertices=segments,radius1=1,depth=2)
        elif primitive=='torus':bpy.ops.mesh.primitive_torus_add(major_segments=segments,minor_segments=max(3,segments//2))
        obj=bpy.context.object;obj.name=op.get('name',primitive.title());obj.location=op.get('vector',[0,0,0])
        data=dump_object(obj);doc['objects'].append(data);objects[data['id']]=obj;return
    if kind in ('sweep','revolve'):
        profile=op.get('profile')
        if not profile:raise ValueError('Supply a closed profile of at least 3 points')
        verts=[];faces=[];n=len(profile)
        if kind=='sweep':
            points=op.get('points',[])
            if len(points)<2:raise ValueError('Sweep requires a path')
            for i,p in enumerate(points):
                tangent=Vector(points[min(i+1,len(points)-1)])-Vector(points[max(i-1,0)])
                if tangent.length<1e-6:raise ValueError('Path has duplicate points')
                rotation=Vector((0,0,1)).rotation_difference(tangent.normalized())
                verts.extend(list(Vector(p)+rotation@Vector((x,y,0))) for x,y in profile)
            rings=len(points)
        else:
            rings=max(3,min(op.get('segments',16),64))
            for i in range(rings):
                a=i/rings*math.tau;verts.extend([x*math.cos(a),y,x*math.sin(a)] for x,y in profile)
        for r in range(rings if kind=='revolve' else rings-1):
            nxt=(r+1)%rings
            for j in range(n):faces.append([r*n+j,r*n+(j+1)%n,nxt*n+(j+1)%n,nxt*n+j])
        if kind=='sweep':faces.extend([list(reversed(range(n))),list(range((rings-1)*n,rings*n))])
        mesh=bpy.data.meshes.new(kind);mesh.from_pydata(verts,[],faces);obj=bpy.data.objects.new(op.get('name',kind),mesh);bpy.context.collection.objects.link(obj)
        data=dump_object(obj);doc['objects'].append(data);objects[data['id']]=obj;return
    data=next((o for o in doc['objects'] if o['id']==op.get('objectId')),None)
    if not data:raise ValueError('Select an existing object')
    if data['locked'] or data['reference']:raise ValueError('Object is locked or a reference; create an editable copy first')
    obj=objects[data['id']];activate(obj)
    if kind=='bake':
        if data['modifiers']:raise ValueError('Apply target modifiers before baking its UVs')
        if not data['materials'] or data['uvStale'] or any(not f.get('uv') for f in data['faces']):raise ValueError('Create materials and unwrap the target before baking')
        # Material edits earlier in this batch live in the document, not the old Blender slots.
        bpy.data.objects.remove(obj,do_unlink=True);obj=load_object(data);objects[data['id']]=obj;activate(obj)
        bpy.context.scene.render.engine='CYCLES';bpy.context.scene.cycles.device='CPU';bpy.context.scene.cycles.samples=8
        size=op.get('resolution',512);channel=op.get('bake','occlusion');image=bpy.data.images.new('Mesh Studio bake',width=size,height=size,alpha=False);image.colorspace_settings.name='sRGB' if channel=='color' else 'Non-Color'
        for mat in obj.data.materials:
            node=mat.node_tree.nodes.new('ShaderNodeTexImage');node.image=image;mat.node_tree.nodes.active=node
        source=objects.get(op.get('target'))
        if source==obj:raise ValueError('Bake source must differ from the target')
        if source and next(o for o in doc['objects'] if o['id']==op['target'])['modifiers']:raise ValueError('Apply source modifiers before baking')
        if source:source.select_set(True)
        options={'type':{'normal':'NORMAL','occlusion':'AO','color':'DIFFUSE'}[channel],'margin':8,'use_selected_to_active':bool(source),'cage_extrusion':max(0,min(op.get('amount',.02),1))}
        if channel=='color':options['pass_filter']={'COLOR'}
        bpy.ops.object.bake(**options)
        image.filepath_raw=str(jobdir/'baked.png');image.file_format='PNG';image.save();png='data:image/png;base64,'+base64.b64encode((jobdir/'baked.png').read_bytes()).decode()
        for mat in data['materials']:mat['maps'][channel]=png
        bpy.data.images.remove(image);return
    if kind=='paint':
        index=op.get('materialIndex',0)
        if index>=len(data['materials']):raise ValueError('Create a material before painting')
        material=data['materials'][index];layers=material.setdefault('paintLayers',[])
        if not layers and material.get('maps',{}).get('color'):material['paintBase']=material['maps']['color']
        if op.get('layer'):
            layer=op['layer'];previous=next((i for i,l in enumerate(layers) if l['id']==layer['id']),None)
            if previous is None:layers.append(layer)
            else:layers[previous]=layer
        elif op.get('layerId'):layers[:]=[l for l in layers if l['id']!=op['layerId']]
        else:raise ValueError('Supply layer or layerId')
        if len(layers)>12:raise ValueError('Maximum 12 paint layers')
        def pixels(png):
            filename=jobdir/(uuid.uuid4().hex+'.png');filename.write_bytes(base64.b64decode(png.split(',',1)[1],validate=True));image=bpy.data.images.load(str(filename));image.colorspace_settings.name='Non-Color'
            if max(image.size)>2048:raise ValueError('Paint textures are limited to 2048 pixels')
            size=tuple(image.size);values=np.empty(size[0]*size[1]*4,dtype=np.float32);image.pixels.foreach_get(values);bpy.data.images.remove(image);return size,values.reshape((-1,4))
        size=(512,512);base=None
        if material.get('paintBase'):size,base=pixels(material['paintBase'])
        elif layers:size,_=pixels(layers[0]['image'])
        if base is None:base=np.ones((size[0]*size[1],4),dtype=np.float32)
        for layer in layers:
            if not layer.get('enabled',True):continue
            layer_size,color=pixels(layer['image'])
            if layer_size!=size:raise ValueError('Paint layers and base texture must have matching dimensions')
            alpha=color[:,3:4]*layer.get('opacity',1)
            if layer.get('mask'):
                mask_size,mask=pixels(layer['mask'])
                if mask_size!=size:raise ValueError('Mask dimensions must match')
                alpha=alpha*mask[:,:1]*mask[:,3:4]
            out_alpha=alpha+base[:,3:4]*(1-alpha)
            base[:,:3]=np.divide(color[:,:3]*alpha+base[:,:3]*base[:,3:4]*(1-alpha),out_alpha,out=np.zeros_like(base[:,:3]),where=out_alpha>0)
            base[:,3:4]=out_alpha
        image=bpy.data.images.new('Paint composite',width=size[0],height=size[1],alpha=True);image.colorspace_settings.name='Non-Color';image.pixels.foreach_set(base.ravel());image.file_format='PNG';image.filepath_raw=str(jobdir/'paint.png');image.save()
        material['maps']['color']='data:image/png;base64,'+base64.b64encode((jobdir/'paint.png').read_bytes()).decode();bpy.data.images.remove(image);return
    if kind=='duplicate':
        copy_obj=obj.copy();copy_obj.data=obj.data.copy();bpy.context.collection.objects.link(copy_obj)
        copy_data=dict(data);copy_data['id']=uuid.uuid4().hex;copy_data['name']=op.get('name',data['name']+' copy');copy_obj.location+=Vector(op.get('vector',[0,0,0]));copy_data=dump_object(copy_obj,copy_data)
        doc['objects'].append(copy_data);objects[copy_data['id']]=copy_obj;return
    if kind=='join':
        other=next((o for o in doc['objects'] if o['id']==op.get('target')),None)
        if not other or other is data:raise ValueError('Join requires another object')
        if any(o['locked'] or o['reference'] or o['protectedVertices'] or o['modifiers'] for o in (data,other)):raise ValueError('Join requires unlocked, unprotected objects with applied modifiers')
        objects[other['id']].select_set(True);bpy.ops.object.join()
        data['materials']=[imported_material(m) for m in obj.data.materials if m]
        data['uvStale']=True;data['groups']={}
        doc['objects'][doc['objects'].index(data)]=dump_object(obj,data);doc['objects'].remove(other);objects.pop(other['id'])
        for attachment in doc['attachments']:
            if attachment['objectId']==other['id']:raise ValueError('Remove or reparent source attachments before joining')
        return
    if kind=='separate':
        if data['protectedVertices'] or data['modifiers']:raise ValueError('Separate requires unprotected geometry with applied modifiers')
        bm=bmesh.new();bm.from_mesh(obj.data);vs,es,fs=select_elements(bm,data,op.get('selection'))
        if not fs or len(fs)==len(bm.faces):raise ValueError('Select a proper subset of faces to separate')
        for f in bm.faces:f.select=f in fs
        bm.to_mesh(obj.data);bm.free();before=set(bpy.data.objects);bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.separate(type='SELECTED');bpy.ops.object.mode_set(mode='OBJECT')
        new_obj=next(o for o in bpy.data.objects if o not in before);new_data=dict(data);new_data['id']=uuid.uuid4().hex;new_data['name']=op.get('name',data['name']+' separated');new_data['uvStale']=True
        doc['objects'][doc['objects'].index(data)]=dump_object(obj,data);new_data=dump_object(new_obj,new_data);doc['objects'].append(new_data);objects[new_data['id']]=new_obj;return
    if kind in ('modifier','remove_modifier','apply_modifier'):
        if kind=='modifier':
            m=op['modifier'];data['modifiers']=[v for v in data['modifiers'] if v['id']!=m['id']]+[m]
        else:
            m=next((m for m in data['modifiers'] if m['id']==op.get('modifierId')),None)
            if not m:raise ValueError('Unknown modifier')
            if kind=='apply_modifier':
                if data['protectedVertices']:raise ValueError('Unprotect geometry before applying topology modifiers')
                add_modifier(obj,m,objects);bpy.ops.object.modifier_apply(modifier=m['id']);data['uvStale']=True
            data['modifiers']=[v for v in data['modifiers'] if v['id']!=m['id']]
        doc['objects'][doc['objects'].index(data)]=dump_object(obj,data);return
    if kind=='uv':
        bm=bmesh.new();bm.from_mesh(obj.data);vs,es,fs=select_elements(bm,data,op.get('selection'))
        for f in bm.faces:f.select=f in fs
        bm.to_mesh(obj.data);bm.free();bpy.ops.object.mode_set(mode='EDIT')
        mode=op.get('mode','smart')
        if mode=='smart':bpy.ops.uv.smart_project(angle_limit=math.radians(66),island_margin=.02)
        elif mode=='unwrap':bpy.ops.uv.unwrap(method='ANGLE_BASED',margin=.02)
        elif mode=='cube':bpy.ops.uv.cube_project(cube_size=2)
        elif mode=='cylinder':bpy.ops.uv.cylinder_project()
        elif mode=='sphere':bpy.ops.uv.sphere_project()
        elif mode=='pack':bpy.ops.uv.pack_islands(margin=.02)
        else:raise ValueError('Unsupported unwrap method')
        bpy.ops.object.mode_set(mode='OBJECT');data['uvStale']=False
        doc['objects'][doc['objects'].index(data)]=dump_object(obj,data);return
    bm=bmesh.new();bm.from_mesh(obj.data);vs,es,fs=select_elements(bm,data,op.get('selection'))
    current=sum(len(f.verts)-2 for f in bm.faces)
    estimate=current+(len(es)*2*min(segments,8) if kind=='bevel' else len(fs)*8 if kind=='extrude' else current*((min(segments,8)+1)**2-1) if kind=='subdivide' else 0)
    if kind in ('bevel','extrude','subdivide') and estimate>doc['budget']['hard']:bm.free();raise ValueError('Estimated geometry exceeds hard budget; reduce selection or segments')
    vl=bm.verts.layers.int.get('bk_vertex');protected=set(data['protectedVertices'])
    if kind not in ('protect','group','seam','material','uv_transform') and any(v[vl] in protected for v in vs):bm.free();raise ValueError('Selection includes protected vertices')
    topology=kind in ('extrude','inset','bevel','subdivide','merge','dissolve','fill','bridge','cut','delete','separate','join','optimize')
    if kind=='transform':
        rotation=op.get('rotation',[0,0,0]);matrix=Matrix.Identity(4)
        for axis,angle in zip('XYZ',rotation):matrix=matrix@Matrix.Rotation(angle,4,axis)
        for v in vs:
            co=v.co;scale=op.get('scale',[1,1,1]);co=Vector([co[i]*scale[i] for i in range(3)])
            v.co=matrix@co+Vector(op.get('vector',[0,0,0]))
    elif kind=='extrude':
        if not fs:raise ValueError('Extrude requires faces')
        result=bmesh.ops.extrude_face_region(bm,geom=fs)
        bmesh.ops.translate(bm,verts=[v for v in result['geom'] if isinstance(v,bmesh.types.BMVert)],vec=Vector(op.get('vector',[0,amount,0])))
        bmesh.ops.delete(bm,geom=[f for f in fs if f.is_valid],context='FACES_ONLY')
    elif kind=='inset':bmesh.ops.inset_region(bm,faces=fs,thickness=abs(amount),use_even_offset=True,use_boundary=True)
    elif kind=='bevel':bmesh.ops.bevel(bm,geom=es,offset=abs(amount),segments=min(segments,8),affect='EDGES')
    elif kind=='subdivide':bmesh.ops.subdivide_edges(bm,edges=es,cuts=min(segments,8),use_grid_fill=True)
    elif kind=='merge':bmesh.ops.remove_doubles(bm,verts=vs,dist=max(0,min(amount,.1)))
    elif kind=='dissolve':bmesh.ops.dissolve_edges(bm,edges=es,use_verts=False,use_face_split=False)
    elif kind=='fill':bmesh.ops.holes_fill(bm,edges=es,sides=0)
    elif kind=='bridge':bmesh.ops.bridge_loops(bm,edges=es)
    elif kind=='cut':
        if len(vs)!=2:raise ValueError('Cut requires exactly two vertices')
        bmesh.ops.connect_vert_pair(bm,verts=vs)
    elif kind=='delete':
        if fs:bmesh.ops.delete(bm,geom=fs,context='FACES')
        elif vs:bmesh.ops.delete(bm,geom=vs,context='VERTS')
    elif kind=='normals':bmesh.ops.recalc_face_normals(bm,faces=fs or list(bm.faces))
    elif kind=='seam':
        for e in es:e.seam=op.get('enabled',True)
    elif kind=='protect':
        selected={v[vl] for v in vs};data['protectedVertices']=list(protected|selected if op.get('enabled',True) else protected-selected)
    elif kind=='group':data['groups'][op.get('name','selection')]=[v[vl] for v in vs]
    elif kind=='uv_transform':
        layer=bm.loops.layers.uv.verify();offset=op.get('vector',[0,0,0]);scale=op.get('scale',[1,1,1]);angle=op.get('amount',0)
        for f in fs:
            for l in f.loops:
                x,y=l[layer].uv;x=(x-.5)*scale[0];y=(y-.5)*scale[1]
                l[layer].uv=(x*math.cos(angle)-y*math.sin(angle)+.5+offset[0],x*math.sin(angle)+y*math.cos(angle)+.5+offset[1])
    elif kind=='material':
        index=op.get('materialIndex',0)
        if index>len(data['materials']):raise ValueError('Material slots must be contiguous')
        if op.get('material'):
            if index==len(data['materials']):data['materials'].append(op['material'])
            else:data['materials'][index]=op['material']
        for f in fs:f.material_index=index
    elif kind=='optimize':
        # ponytail: conservative dissolve only; collapse decimation is not safe enough for protected UV/detail guarantees.
        bmesh.ops.dissolve_limit(bm,angle_limit=math.radians(min(abs(amount),5)),verts=vs,edges=es,delimit={'NORMAL','MATERIAL','SEAM','SHARP','UV'})
        bmesh.ops.delete(bm,geom=[v for v in bm.verts if not v.link_edges],context='VERTS')
    else:raise ValueError('Operation not implemented: '+kind)
    if topology and doc['budget'].get('autoClean',True) and bm.faces:
        keep=protected|{v for group in data.get('groups',{}).values() for v in group}
        bmesh.ops.delete(bm,geom=[v for v in bm.verts if not v.link_edges and v[vl] not in keep],context='VERTS')
    bm.normal_update();bm.to_mesh(obj.data);bm.free()
    if topology and kind!='optimize':data['uvStale']=True
    doc['objects'][doc['objects'].index(data)]=dump_object(obj,data)

def imported_material(mat):
    result={'name':mat.name,'color':'#9babc0','roughness':.6,'metalness':0,'opacity':1,'maps':{}}
    if not mat.use_nodes:return result
    bsdf=next((n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED'),None)
    if not bsdf:return result
    color=bsdf.inputs['Base Color'].default_value
    result.update(color='#'+''.join(f'{round(srgb(max(0,min(1,c)))*255):02x}' for c in color[:3]),roughness=bsdf.inputs['Roughness'].default_value,metalness=bsdf.inputs['Metallic'].default_value,opacity=bsdf.inputs['Alpha'].default_value)
    for key,socket in [('color','Base Color'),('roughness','Roughness'),('metalness','Metallic'),('normal','Normal'),('emissive','Emission Color')]:
        links=bsdf.inputs[socket].links
        if not links:continue
        if key=='color':result['color']='#ffffff'
        link=links[0];node=link.from_node;component=None
        if key in ('roughness','metalness'):
            result[key]=1
            if node.type=='MATH' and node.operation=='MULTIPLY':
                linked=[s for s in node.inputs[:2] if s.links];constant=[s for s in node.inputs[:2] if not s.links]
                if len(linked)==1 and len(constant)==1:result[key]=constant[0].default_value;link=linked[0].links[0];node=link.from_node
            if node.type in ('SEPARATE_COLOR','SEPRGB') and node.inputs[0].links:
                component={'Red':0,'Green':1,'Blue':2,'R':0,'G':1,'B':2}.get(link.from_socket.name)
                if component is not None:node=node.inputs[0].links[0].from_node
        if node.type=='NORMAL_MAP' and node.inputs['Color'].links:node=node.inputs['Color'].links[0].from_node
        if key=='color' and node.type=='MIX_RGB' and node.blend_type=='MULTIPLY':
            linked=[socket for socket in list(node.inputs)[1:] if socket.links];constant=[socket for socket in list(node.inputs)[1:] if not socket.links]
            if len(linked)==1 and constant:
                result['color']='#'+''.join(f'{round(srgb(max(0,min(1,c)))*255):02x}' for c in constant[0].default_value[:3]);node=linked[0].links[0].from_node
        if node.type=='TEX_IMAGE' and node.image:
            if max(node.image.size)>4096:raise ValueError('Imported texture exceeds 4096 pixels')
            filename=jobdir/(uuid.uuid4().hex+'.png');copy=node.image.copy()
            if component is not None:
                copy.colorspace_settings.name='Non-Color';pixels=np.empty(len(copy.pixels),dtype=np.float32);copy.pixels.foreach_get(pixels);pixels=pixels.reshape((-1,4));pixels[:,:3]=pixels[:,component:component+1];copy.pixels.foreach_set(pixels.ravel())
            copy.filepath_raw=str(filename);copy.file_format='PNG';copy.save();bpy.data.images.remove(copy)
            raw=filename.read_bytes()
            if len(raw)>6*1024*1024:raise ValueError('Imported texture exceeds 6 MiB')
            result['maps'][key]='data:image/png;base64,'+base64.b64encode(raw).decode()
        else:warnings.append('Material '+mat.name+' channel '+key+' uses unsupported node '+node.type)
    return result

def main(request):
    bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
    doc=request['document'];objects={o['id']:load_object(o) for o in doc['objects']}
    action=request['action']
    if action=='import':
        before=set(bpy.data.objects);filename=jobdir/request['filename'];ext=filename.suffix.lower()
        if ext in ('.glb','.gltf'):bpy.ops.import_scene.gltf(filepath=str(filename),import_pack_images=True)
        elif ext=='.fbx':
            # Blender must not follow external file paths embedded in an imported FBX.
            from io_scene_fbx import parse_fbx
            tree,_version=parse_fbx.parse(str(filename))
            def validate_paths(element):
                if element.id.lower() in (b'filename',b'relativefilename'):
                    for value in element.props:
                        if isinstance(value,bytes):
                            value=value.decode('utf8','replace').rstrip('\0')
                            if value and (':' in value or '/' in value or '\\' in value):raise ValueError('FBX references external texture paths; package as embedded GLB or use filename-only supplied textures')
                for child in element.elems:validate_paths(child)
            validate_paths(tree)
            bpy.ops.import_scene.fbx(filepath=str(filename),use_image_search=False)
        elif ext=='.obj':bpy.ops.wm.obj_import(filepath=str(filename),forward_axis='NEGATIVE_Z',up_axis='Y')
        elif ext=='.stl':bpy.ops.wm.stl_import(filepath=str(filename),forward_axis='NEGATIVE_Z',up_axis='Y')
        else:raise ValueError('Unsupported mesh file')
        convert=Matrix.Rotation(-math.pi/2,4,'X')
        for obj in list(bpy.data.objects):
            if obj in before or obj.type!='MESH':continue
            obj.data.transform(convert@obj.matrix_world);obj.parent=None;obj.matrix_world=Matrix.Identity(4)
            data=dump_object(obj);data['materials']=[imported_material(mat) for mat in obj.data.materials if mat]
            doc['objects'].append(data);objects[data['id']]=obj
        if len(doc['objects'])==len(before):raise ValueError('Import contains no mesh objects')
    for op in request.get('operations',[]):
        operate(doc,op,objects)
        if len(doc['objects'])>64:raise ValueError('Project exceeds 64 objects')
        for data in doc['objects']:
            count=sum(len(f['vertices'])-2 for f in data['faces'])
            if count>100000:raise ValueError('Geometry worker safety budget exceeded')
            if action!='import' and not data['reference'] and count>doc['budget']['hard']:raise ValueError('Operation exceeds hard triangle budget; reduce segments or split the model')
    previews=[];contact_issues=[]
    if action=='export':
        for data in doc['objects']:
            bpy.data.objects.remove(objects[data['id']],do_unlink=True)
            objects[data['id']]=load_object(data,portable=True)
    for data in doc['objects']:
        obj=objects[data['id']]
        estimate=sum(len(f['vertices'])-2 for f in data['faces'])
        for m in data['modifiers']:
            if not m['enabled']:continue
            if m['type']=='subdivision':estimate*=4**min(m['segments'],3)
            elif m['type']=='array':estimate*=m['segments']
            elif m['type'] in ('mirror','solidify'):estimate*=3
            elif m['type']=='bevel':estimate*=1+6*min(m['segments'],8)
            elif m['type']=='boolean':estimate+=sum(len(f['vertices'])-2 for other in doc['objects'] if other['id']==m.get('target') for f in other['faces'])
        if data['modifiers'] and estimate>doc['budget']['hard']:raise ValueError('Estimated modifier stack exceeds hard triangle budget; reduce modifier complexity')
        for m in data['modifiers']:add_modifier(obj,m,objects)
    bpy.context.view_layer.update()
    for data in doc['objects']:
        obj=objects[data['id']];evaluated=obj.evaluated_get(bpy.context.evaluated_depsgraph_get());mesh=evaluated.to_mesh()
        mesh.calc_loop_triangles();count=len(mesh.loop_triangles)
        if not data['reference'] and action not in ('import','evaluate') and count>doc['budget']['hard']:raise ValueError('Evaluated modifiers exceed hard triangle budget')
        verts=[list(v.co) for v in mesh.vertices];triangles=[];uv=mesh.uv_layers.active
        face_ids=mesh.attributes.get('bk_face')
        for tri in mesh.loop_triangles:
            triangles.append({'vertices':list(tri.vertices),'normals':[list(mesh.corner_normals[i].vector) for i in tri.loops],'uv':[list(uv.data[i].uv) for i in tri.loops] if uv else [[0,0]]*3,'faceId':face_ids.data[tri.polygon_index].value if face_ids else 0,'material':tri.material_index})
        previews.append({'id':data['id'],'vertices':verts,'triangles':triangles,'matrixWorld':[obj.matrix_world[row][col] for col in range(4) for row in range(4)]})
        contact_issues.extend(analyze_contact(data,mesh,obj.matrix_world))
        evaluated.to_mesh_clear()
    if action=='export':
        bpy.ops.object.select_all(action='DESELECT')
        for data in doc['objects']:
            obj=objects[data['id']]
            if not data['reference']:
                obj.name=data['name'];obj.matrix_world=Matrix.Rotation(math.pi/2,4,'X')@obj.matrix_world;obj.select_set(True)
        if not bpy.context.selected_objects:raise ValueError('No exportable mesh objects')
        bpy.ops.export_scene.gltf(filepath=str(jobdir/'model.glb'),export_format='GLB',use_selection=True,export_apply=True,export_yup=True,export_animations=False,export_cameras=False,export_lights=False)
    doc['warnings']=list(dict.fromkeys(doc.get('warnings',[])+warnings))[:200]
    return {'document':doc,'previews':previews,'blenderVersion':bpy.app.version_string,'warnings':warnings,'contactIssues':contact_issues}

args=sys.argv[sys.argv.index('--')+1:];jobdir=Path(args[0]).resolve()
try:
    result=main(json.loads((jobdir/'request.json').read_text(encoding='utf8')))
    (jobdir/'result.json').write_text(json.dumps(result,allow_nan=False),encoding='utf8')
except Exception as error:
    (jobdir/'result.json').write_text(json.dumps({'error':str(error)}),encoding='utf8')
    raise
