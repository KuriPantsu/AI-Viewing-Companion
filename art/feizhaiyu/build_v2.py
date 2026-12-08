"""Rig the approved V2 paintings for the action lab. Run from any directory."""
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.interpolate import RBFInterpolator
from autorig.build import ArtMeshSpec, RigBuilder
from autorig.mesh import Mesh
from autorig.emit import model3, cdi3, eye_blink_group, lipsync_group
import v2_face
from build_model import HERE, grid_indices, share_registered_positions, write_json

ART = HERE / 'v2-preview'
OUT = HERE.parents[1] / 'frontend/public/models/feizhaiyu-v2'
NAME = 'FeizhaiyuV2'
STATES = ('idle', 'listening', 'thinking', 'ready', 'happy', 'sad', 'doubtful', 'surprised', 'petted')
# Eye-line angle, hand height, and duration for each of the nine drawings.
ANGLES = (0, -9, 1, 0, -1, 2, -6, 0, 2)
PARAMS = {'ParamAngleZ': ([-10, 0, 10], 0), 'ParamBreath': ([0, 1], 0),
          'ParamHand': ([0, .17, .30, .5, .68, .81, 1], 0), 'ParamTailSwing': ([-1, -.4, 0, .4, 1], 0),
          **v2_face.PARAMS}
SIZE = 1024
CENTER = np.array([234., 209.])
PPU = 209.


def sheet(name, cols, rows):
    image = Image.open(ART / (name + '.png')).convert('RGBA')
    a = np.array(image)
    # The reference PNGs contain near-transparent compression speckles.
    a[:, :, 3] = np.where(a[:, :, 3] < 30, 0, np.minimum(255, a[:, :, 3].astype(int) * 255 // 251))
    image = Image.fromarray(a)
    return [image.crop((round(c*image.width/cols), round(r*image.height/rows),
                        round((c+1)*image.width/cols), round((r+1)*image.height/rows)))
            for r in range(rows) for c in range(cols)]


def grid(box, step=12):
    x, y, r, b = box
    xs = np.linspace(x, r, math.ceil((r-x)/step)+1)
    ys = np.linspace(y, b, math.ceil((b-y)/step)+1)
    return np.array([(i,j) for j in ys for i in xs]), grid_indices(len(xs),len(ys))


def registered(image, box, anchor, target, scale=1., angle=0.):
    """Sample an approved drawing onto the neutral model's coordinate system."""
    c, s = np.cos(angle)*scale, np.sin(angle)*scale
    dx, dy = np.array(box[:2])-target
    return image.transform((box[2]-box[0],box[3]-box[1]), Image.Transform.AFFINE,
        (c,-s,anchor[0]+c*dx-s*dy, s,c,anchor[1]+s*dx+c*dy), Image.Resampling.NEAREST)


def model_coordinates(points, values):
    x,y = points.T
    # The head turns at the collar. The skirt hem, feet and tail root stay planted.
    pivot = np.array([234., 248.])
    t = np.radians(values.get('ParamAngleZ',0))*np.clip((335-y)/90,0,1)
    dx,dy = (points-pivot).T
    xx = pivot[0]+np.cos(t)*dx-np.sin(t)*dy
    yy = pivot[1]+np.sin(t)*dx+np.cos(t)*dy
    chest = np.maximum(0,1-((x-234)/63)**2)**2 * np.maximum(0,1-((y-281)/38)**2)**2
    breath = values.get('ParamBreath',0)*chest
    return (np.column_stack((xx+(x-234)*.021*breath,yy-2.2*breath))-CENTER)/PPU


def build():
    OUT.mkdir(parents=True,exist_ok=True)
    rig = RigBuilder(418,418)
    rig.canvas.pixels_per_unit = PPU
    rig.canvas.canvas_flag = 0
    ids = {p:rig.add_param(p,ks[0],ks[-1],default,ks) for p,(ks,default) in PARAMS.items()}
    atlas = Image.new('RGBA',(SIZE,SIZE))
    tx,ty,row_h = 2,2,0
    opacity = []

    def layer(name, image, box, keys, alpha=lambda v: 1., points=None, indices=None, shape=None):
        nonlocal tx,ty,row_h
        if tx+image.width+2 > SIZE:
            tx,ty,row_h = 2,ty+row_h+4,0
        assert ty+image.height+2 <= SIZE, 'texture atlas overflow'
        atlas.paste(image,(tx,ty))
        if points is None:
            points,indices = grid(box)
        uv = (points-np.array(box[:2])+[tx,ty])/SIZE
        tx += image.width+4
        row_h = max(row_h,image.height)
        def deform(cell):
            v = {k:PARAMS[k][0][i] for k,i in zip(keys,cell)}
            return model_coordinates(shape(v) if shape else points,v)
        mesh = Mesh(model_coordinates(points,{}),uv,indices)
        rig.add_mesh(ArtMeshSpec('Art'+name,mesh,rig.add_part('Part'+name),draw_order=len(opacity),
                                 bound_params=[ids[k] for k in keys],deform=deform))
        opacity.append((keys,alpha))

    poses, hands, faces = sheet('poses',3,3),sheet('hand',3,1),sheet('face',3,2)
    body = poses[0].copy()
    cut = Image.new('L',body.size)
    ImageDraw.Draw(cut).polygon([(306,321),(313,311),(325,301),(338,310),(341,323),
        (359,323),(362,327),(361,359),(316,363),(317,351),(308,342)],fill=255)
    mirror = body.transform(body.size,Image.Transform.AFFINE,(-1,0,469,0,1,0))
    body.paste(mirror,mask=cut)
    # Restore the hair and skirt behind the resting arm using the raised-arm
    # study. The three arm layers then move over a single clean body.
    arm_box = (145,218,225,323)
    stages = [body.crop(arm_box),
              registered(hands[1],arm_box,(349,513),(235,249),2.1),
              registered(hands[2],arm_box,(313,513),(235,249),2.1)]
    outlines_arm = [
        [(191,251),(198,253),(200,266),(198,278),(193,286),(185,300),
         (180,307),(176,312),(172,315),(165,318),(158,317),(153,311),
         (153,303),(156,297),(158,292),(166,281),(177,267),(181,258)],
        [(195,236),(201,235),(206,237),(212,233),(214,235),(213,242),
         (209,246),(211,253),(211,258),(206,261),(201,260),(198,268),
         (194,280),(186,289),(180,293),(170,291),(162,287),(158,280),
         (158,272),(161,260),(171,252),(178,252),(183,246),(187,241)],
        [(198,236),(204,231),(210,225),(215,224),(217,226),(216,232),
         (210,238),(210,242),(215,246),(215,251),(211,255),(205,256),
         (202,269),(196,278),(186,287),(178,289),(169,287),(161,280),
         (158,273),(158,263),(161,254),(170,248),(177,245),(184,243),(189,241)]]
    arm_masks = []
    for outline in outlines_arm:
        mask = Image.new('L',body.size)
        ImageDraw.Draw(mask).polygon(outline,fill=255)
        arm_masks.append(mask.crop(arm_box))
    raised = np.array(registered(poses[2],arm_box,(185,250),(235,249)))
    yy,xx = np.indices(raised.shape[:2])
    hidden = np.array(arm_masks[2].filter(ImageFilter.MaxFilter(5)))>0
    hair = np.array(body)[yy+arm_box[1]+9,np.maximum(141,xx+arm_box[0]-24)]
    raised[hidden] = hair[hidden]
    cleared = Image.fromarray(raised)
    body.paste(cleared,arm_box[:2],arm_masks[0].filter(ImageFilter.GaussianBlur(.45)))
    # Prepare the painted mouth before packing the body into the atlas. It is
    # drawn above the base, independent of texture packing order.
    eye_art = v2_face.separate_eyes(body)
    portrait_lips = v2_face.mouth(body,faces[5],layer)
    rig.meshes[-1].draw_order = 35
    layer('Body',body,(0,0,418,418),['ParamAngleZ','ParamBreath'])

    # Follow the five authored silhouettes with one continuous mesh. All landmarks
    # are in the same thumbnail coordinates as the approved tail rhythm study.
    fin = sheet('tail',5,1)[0].resize((186,310),Image.Resampling.LANCZOS)
    box = (12,82,175,212)
    fin = fin.crop(box)
    p,idx = grid(box,9)
    neutral = np.array([(19,174),(20,200),(47,192),(57,160),(84,89),(108,141),
                        (165,152),(145,181),(85,190)],float)
    # Coordinates are offsets from the neutral root, in the sheet's common scale.
    outlines = [
        [(19,174),(20,200),(48,218),(59,203),(110,139),(110,192),(169,228),(134,245),(86,238)],
        [(19,174),(20,200),(46,193),(57,164),(91,95),(111,152),(165,171),(143,199),(84,199)],
        neutral,
        [(19,174),(20,200),(47,188),(55,154),(91,81),(108,134),(166,138),(146,165),(86,179)],
        [(19,174),(20,200),(50,180),(65,133),(100,62),(118,118),(173,124),(149,154),(90,165)]]
    swing = PARAMS['ParamTailSwing'][0]
    root = np.array([304.,348.])
    def place(q):
        return root+(q-[20,188])*.38
    shapes = {v:place(p+RBFInterpolator(neutral,np.asarray(o)-neutral)(p)) for v,o in zip(swing,outlines)}
    layer('Tail',fin,box,['ParamTailSwing'],points=p,indices=idx,shape=lambda v:shapes[v['ParamTailSwing']])

    # A small section of the skirt hides the attachment point in every keyform.
    cover_box = (295,327,321,367)
    cover = body.crop(cover_box)
    mask = Image.new('L',cover.size)
    ImageDraw.Draw(mask).polygon([(0,0),(9,0),(12,8),(14,15),(21,22),(24,29),(15,36),(0,40)], fill=255)
    cover.putalpha(Image.fromarray(np.minimum(np.array(mask),np.array(cover.getchannel('A')))))
    layer('SkirtSeam',cover,cover_box,['ParamAngleZ'])

    # Match the shoulder, elbow, wrist, palm and fingertip of each painted
    # arm. The wrist passes the chest before the fingertip reaches the chin.
    skeletons = np.array([
        [(193,257),(181,277),(171,297),(166,307),(162,315)],
        [(193,257),(171,279),(183,263),(194,251),(212,236)],
        [(193,257),(171,273),(184,256),(196,245),(215,226)]],float)
    p,tri = grid(arm_box,5)
    for i,tile in enumerate(stages):
        masked = tile.copy()
        masked.putalpha(Image.fromarray(np.minimum(np.array(arm_masks[i].filter(ImageFilter.GaussianBlur(.45))),
                                                   np.array(tile.getchannel('A')))))
        # Among nearby bones the fingertip follows the palm, while the upper
        # sleeve follows the elbow and stays attached at the shoulder.
        weights = 1/(1+np.sum((p[:,None,:]-skeletons[i])**2,axis=2))**1.6
        weights /= weights.sum(axis=1,keepdims=True)
        def shape(v,i=i,weights=weights):
            value = v['ParamHand']*2
            k = min(1,int(value))
            bones = skeletons[k]+(value-k)*(skeletons[k+1]-skeletons[k])
            return p+weights@(bones-skeletons[i])
        def ink(v,i=i):
            h = v['ParamHand']
            return float((i==0 and h<=.17) or (i==1 and .30<=h<=.68) or (i==2 and h>=.81))
        layer('Arm'+str(i),masked,arm_box,['ParamAngleZ','ParamBreath','ParamHand'],ink,p,tri,shape)
        rig.meshes[-1].draw_order = 50+i  # The fingertip passes in front of the jaw.

    smile = registered(poses[8],(0,0,418,418),(190,215),(235,225))
    for side in ('R','L'):
        v2_face.eye(side,eye_art[side],layer)
        v2_face.eyelash(side,poses[0],smile,layer)

    atlas.save(OUT/'texture.png',optimize=True)
    portrait = Image.new('RGBA',(418,418))
    portrait.paste(poses[0],(-25,0))
    portrait.paste(portrait_lips,(227-25,222))
    portrait.save(OUT/'portrait.png',optimize=True)
    moc = rig.build()
    moc['art_mesh_src.mask_off'] = [0]*len(opacity)
    for start,count,(keys,fn) in zip(moc['art_mesh_src.keyform_off'],moc['art_mesh_src.key_len'],opacity):
        for j in range(count):
            index = j
            values = {}
            for key in keys:
                levels = PARAMS[key][0]
                values[key] = levels[index % len(levels)]
                index //= len(levels)
            moc['art_mesh_key_src.opacity'][start+j] = fn(values)
    share_registered_positions(moc)
    moc.to_file(OUT/(NAME+'.moc3'))
    manifest = model3(NAME,['texture.png'],False,True,[eye_blink_group(ids),lipsync_group(ids)])
    expressions = []
    (OUT/'expressions').mkdir(exist_ok=True)
    for i,state in enumerate(STATES):
        path = 'expressions/'+state+'.exp3.json'
        values = {'ParamAngleZ':ANGLES[i],'ParamHand':int(state=='thinking'),
                  **{p:values[i] for p,values in v2_face.FEATURES.items()}}
        write_json(OUT/path,{'Type':'Live2D Expression','FadeInTime':.48,'FadeOutTime':.48,
            'Parameters':[{'Id':k,'Value':v,'Blend':'Overwrite'} for k,v in values.items()]})
        expressions.append({'Name':state,'File':path})
    manifest['FileReferences']['Expressions'] = expressions
    write_json(OUT/(NAME+'.model3.json'),manifest)
    write_json(OUT/(NAME+'.cdi3.json'),cdi3(rig.params,rig.parts))


if __name__ == '__main__':
    build()
