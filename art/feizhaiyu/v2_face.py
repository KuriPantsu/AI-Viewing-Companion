"""Landmarks on the approved eye and mouth paintings, in neutral-model pixels."""
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, label
from build_model import grid_indices

# Left/right are the character's own. Open, gaze and brow use the model axes.
# Each row follows the order in the approved 3 by 3 pose sheet.
FEATURES = {
    'ParamEyeROpen':   [1, .96, .66, 1.03, .95, .62, .66, 1.24, 0],
    'ParamEyeLOpen':   [1, 1.04, .66, 1.03, .95, .62, 1.13, 1.24, 0],
    'ParamEyeBallX':   [0, .6, -2.7, 0, 0, -.6, 2.1, 0, 0],
    'ParamBrowRY':     [0, .3, -.38, .12, .28, .9, -.9, 1, .65],
    'ParamBrowLY':     [0, -.2, -.38, .12, .28, .9, .85, 1, .65],
    'ParamEyeSmile':   [0, 0, 0, 0, .24, 0, 0, 0, 1],
    'ParamMouthWidth': [6.8, 8, 8, 10.5, 7.5, 8, 7, 8.3, 14],
    'ParamMouthForm':  [-1.6, -.55, -.2, 0, .8, -2.2, -.55, 0, 2.7],
    'ParamMouthOpenY': [0, 0, 0, .82, 0, 0, 0, .70, 0],
}
PARAMS = {
    'ParamEyeROpen': ([0, 1, 1.25], 1), 'ParamEyeLOpen': ([0, 1, 1.25], 1),
    'ParamEyeBallX': ([-3, 0, 3], 0), 'ParamEyeSmile': ([0, 1], 0),
    'ParamBrowRY': ([-1, 0, 1], 0), 'ParamBrowLY': ([-1, 0, 1], 0),
    'ParamMouthWidth': ([6, 18], FEATURES['ParamMouthWidth'][0]),
    'ParamMouthForm': ([-3, 4], FEATURES['ParamMouthForm'][0]),
    'ParamMouthOpenY': ([0, 1], 0),
}


def separate_eyes(body):
    """Lift the painted features and restore the skin behind moving ink."""
    original = np.array(body)
    h,w = original.shape[:2]
    yy,xx = np.indices((h,w))
    r,g,b = original[:,:,:3].astype(float).transpose(2,0,1)
    # Match the warm cheek and forehead colours on this painting.
    skin = (r>198)&(r>g+7)&(r>b+15)&(g>176)&(np.abs(g-b)<31)
    weight = gaussian_filter(skin.astype(float),5)
    smooth_skin = np.stack([gaussian_filter(c*skin,5)/np.maximum(weight,1.e-6)
                            for c in (r,g,b)],axis=2)
    restored = original.copy()
    layers = {}
    outline = [(170,188),(173,185),(178,184),(182,181),(188,179),(204,179),
               (211,180),(216,183),(220,187),(216,190),(217,207),(213,215),
               (206,216),(196,216),(189,213),(185,209),(181,206),(180,203),
               (177,203),(175,198),(173,195),(170,192)]
    for side in ('R','L'):
        # Both eyes have the same neutral landmarks in mirrored coordinates.
        right = side=='L'
        mx = 469-xx if right else xx
        paint = Image.new('L',body.size)
        ImageDraw.Draw(paint).polygon([(469-x if right else x,y) for x,y in outline],fill=255)
        eye_mask = np.array(paint)
        # The dark-blue fringe at the upper inside corner stays on the head.
        hair = ((b>r+16)&(mx>208)&(yy<183+(mx-211)*1.18)) | ((b>r+20)&(mx<183)&(yy<187))
        eye_mask[hair] = 0
        # Follow the existing hair/skin silhouette behind the outer lash.
        cheek = np.interp(yy,[179,184,191,198,204,210,218],[183,180,177,177,178,181,188])
        hair_x = np.clip(xx+(7 if right else -7),0,w-1)
        fill = np.where((mx<cheek-.8)[:,:,None],original[yy,hair_x,:3],smooth_skin)
        rim = (mx>=cheek-.8)&(mx<cheek+.7)
        fill[rim] = original[204,177,:3]
        area = eye_mask>0
        restored[area,:3] = np.rint(fill[area]).clip(0,255).astype('uint8')
        brow_mask = ((mx>=198)&(mx<=212)&(yy>=173)&(yy<=179)&(r-g>29)&(r>b+28)&(g<213)&(r>150))
        restored[brow_mask,:3] = np.rint(smooth_skin[brow_mask]).astype('uint8')
        layers[side] = (eye_mask,brow_mask.astype('uint8')*255)

    body.paste(Image.fromarray(restored))
    def isolated(mask):
        tile = original.copy()
        tile[:,:,3] = np.minimum(mask,tile[:,:,3])
        return Image.fromarray(tile)
    return {side:(isolated(eyemask),isolated(browmask)) for side,(eyemask,browmask) in layers.items()}


def lid_landmarks(image, box, open_lid=False):
    rgba = np.array(image.crop(box))
    r,g,b = rgba[:,:,:3].astype(float).transpose(2,0,1)
    ink = (r<106)&(g<83)&(b<110)&(r>g)&(b-r<24)
    if open_lid:
        yy,xx = np.indices(ink.shape)
        xx = xx+box[0]
        if box[0]>235:
            xx = 469-xx
        rim = np.interp(xx,[170,177,183,189,204,211,218,222],[189,185,182,180,180,181,186,190])
        ink &= yy+box[1]>=rim-1.5
    labels,_ = label(ink)
    component = 1+np.argmax(np.bincount(labels.ravel())[1:])
    mask = labels==component
    y,x = np.where(mask)
    cols = np.unique(x)
    xs = np.linspace(cols[0],cols[-1]+1,23)
    top = np.interp(xs,cols+.5,[y[x==c].min() for c in cols])-.65
    bottom = np.interp(xs,cols+.5,[y[x==c].max()+1 for c in cols])+.65
    rgba[:,:,3] = np.where(mask,rgba[:,:,3],0)
    p = np.vstack([np.column_stack((xs,edge)) for edge in (top,bottom)])
    return Image.fromarray(rgba),p+box[:2]


def eyelash(side, neutral, smiling, layer):
    left,right = (169,222) if side=='R' else (247,301)
    _,opened = lid_landmarks(neutral,(left,177,right,204),open_lid=True)
    box = (left,191,right,213)
    tile,closed = lid_landmarks(smiling,box)
    # The painted closed-eye arch retains its thickness while it moves.
    # Follow the open drawing's upper and lower contours on the same strips.
    width = np.ptp(closed[:,0])
    u = (closed[:,0]-closed[:,0].min())/width
    ordinary = closed.copy()
    ordinary[:,1] += 10*(1-(2*u-1)**2)-5
    control = 'ParamEye'+side+'Open'
    def shape(v):
        op = v[control]
        shut = ordinary+(closed-ordinary)*v['ParamEyeSmile']
        return shut+(opened-shut)*op
    layer('Lash'+side,tile,box,['ParamAngleZ',control,'ParamEyeSmile'],points=closed,
          indices=grid_indices(len(closed)//2,2),shape=shape)


def eye(rowside, drawings, layer):
    # The upper and lower boundaries of the original lash have independent
    # rows. The iris folds under it as the eye closes.
    x = np.array([165,171,177,182,188,195,202,210,215,220,225,231],float)
    top = np.array([189,188,185.4,182.7,180.3,180.3,180.5,181.2,183.9,187.5,194,198])
    lash = np.array([191,191.8,196.6,195.3,190.5,187.5,187.3,187.5,189,190.8,196,200])
    bottom = np.array([195,196,201.4,205,209.5,214.8,215.7,215.3,210,204,199,202])
    inside = np.array([0,.74,.98,1,1,1,1,1,1,.88,.30,0])
    pupil = np.array([0,0,.08,.28,.8,1,1,1,.75,.23,0,0])
    arch = np.clip(1-((x-198)/26)**2,0,1)
    if rowside == 'L':
        x = 469-x
    opening, eyebrow = 'ParamEye'+rowside+'Open', 'ParamBrow'+rowside+'Y'

    def shape(v, under_lash=True):
        op = v.get(opening,1)
        smile = v.get('ParamEyeSmile',0)
        gaze = v.get('ParamEyeBallX',0)
        # A resting blink bows down in the middle. The petted drawing has an
        # upturned outer corner and a high central arch.
        closed = 197+6*arch + smile*(8-14*arch)
        closed_top = closed - (3.4+1.2*arch)
        dt = (1-op)*(closed_top-top)*inside
        db = (1-op)*(closed-lash)*inside
        di = (1-op)*(closed-bottom)*inside
        # Extend the iris beneath the ink; filtering the two neighbouring
        # textures edge-to-edge would leave a skin-coloured seam on wide eyes.
        if under_lash:
            db -= 2.2*op*inside
        brow_y = np.minimum(176,top+dt-2)
        xs = [x,x,x,x,x+gaze*pupil*.25,x+gaze*pupil,x+gaze*pupil,x,x]
        ys = [np.full_like(x,155), np.full_like(x,163), brow_y,
              top+dt, lash+db, .48*(lash+db)+.52*(bottom+di), bottom+di,
              np.full_like(x,221.5),np.full_like(x,225)]
        # Keep the cheek still after the aperture has collapsed.
        return np.concatenate([np.column_stack((col,row)) for col,row in zip(xs,ys)])
    rest = shape({},under_lash=False)
    box = (int(min(x)),155,int(max(x)),225)
    keys = ['ParamAngleZ',opening,'ParamEyeBallX','ParamEyeSmile']
    eye_art,brow_art = drawings
    aperture = np.array(eye_art.crop(box))
    r,g,b = aperture[:,:,:3].astype(float).transpose(2,0,1)
    yy,xx = np.indices(r.shape)
    xx = xx+box[0]
    if rowside=='L':
        xx = 469-xx
    lower_lash = np.interp(xx, x if rowside=='R' else 469-x,lash)
    ink = (r<115)&(g<96)&(r>=b*.78)
    aperture[:,:,3][ink|(yy+box[1]<lower_lash-1.5)|(xx<179)|(xx>218)] = 0
    layer('Eye'+rowside,Image.fromarray(aperture),box,keys,points=rest,
          indices=grid_indices(len(x),9),shape=shape)

    brow_box = brow_art.getbbox()
    x0,y0,x1,y1 = brow_box
    brow_box = (x0-1,y0-1,x1+1,y1+1)
    x0,y0,x1,y1 = brow_box
    corners = np.array([(x0,y0),(x1,y0),(x0,y1),(x1,y1)],float)
    def brow_shape(v):
        inward = (corners[:,0]-x0)/(x1-x0)
        if rowside=='L':
            inward = 1-inward
        points = corners.copy()
        points[:,1] += (1-min(1,v[opening]))*9-v[eyebrow]*(.6+3*inward)-max(0,v[opening]-1)*6
        return points
    layer('Brow'+rowside,brow_art.crop(brow_box),brow_box,['ParamAngleZ',eyebrow,opening],
          points=corners,indices=grid_indices(2,2),shape=brow_shape)


def mouth(body, source, layer):
    # A short closed stroke is already painted on the base. Sample the clean
    # skin one line above and below it to restore just that part of the chin.
    resting_ink = body.getpixel((235,225))
    a = np.array(body)
    for y in range(222,229):
        t = (y-221)/8
        a[y,227:243] = np.rint((1-t)*a[221,227:243]+t*a[229,227:243])
    body.paste(Image.fromarray(a[222:229,227:243]),(227,222))

    # Isolate the pigmented lip from the medium-open voice study. Register
    # strips to the actual upper and lower outlines instead of scaling a box.
    box = (222,352,260,385)
    rgba = np.array(source.crop(box))
    r,g,b = rgba[:,:,:3].astype(int).transpose(2,0,1)
    mask = (r-g>40)&(b<195)
    rgba[:,:,3] = np.where(mask,rgba[:,:,3],0)
    yy,xx = np.where(mask)
    left,right = xx.min(),xx.max()+1
    cols = np.arange(left,right)
    high = np.array([yy[xx==i].min() for i in cols],float)
    low = np.array([yy[xx==i].max()+1 for i in cols],float)
    xs = np.linspace(left,right,11)
    upper = np.interp(xs,cols+.5,high)-.7
    lower = np.interp(xs,cols+.5,low)+.7
    edge = np.minimum(upper+4,(upper+lower)/2)
    # UVs live in the study. The shape below is always in the body space.
    uv = np.concatenate([np.column_stack((xs,y)) for y in [upper,edge,lower]])
    u = (xs-(left+right)/2)/((right-left)/2)
    crown = np.clip(1-u*u,0,1)
    def shape(v):
        op = v.get('ParamMouthOpenY',0)
        width = v.get('ParamMouthWidth',PARAMS['ParamMouthWidth'][1])
        curve = v.get('ParamMouthForm',PARAMS['ParamMouthForm'][1])
        center = 225.5 + curve*(crown-.58)
        # All interior triangles flatten to zero height on a closed mouth.
        thickness = 1.3+1.6*np.sqrt(crown)
        gap = op*(2.2+8*np.sqrt(crown))
        y = center - .5*(thickness+gap)
        x = 235 + u*width/2
        return np.concatenate([np.column_stack((x,row)) for row in [y,y+thickness,y+thickness+gap]])
    layer('Mouth',Image.fromarray(rgba),(0,0,rgba.shape[1],rgba.shape[0]),
          ['ParamAngleZ','ParamMouthOpenY','ParamMouthWidth','ParamMouthForm'],points=uv,
          indices=grid_indices(len(xs),3),shape=shape)

    # Use the same closed lip contour in the portrait shown before WebGL is ready.
    patch = body.crop((227,222,243,229))
    ink = Image.new('RGBA',(patch.width*8,patch.height*8))
    top,lower,_ = np.split(shape({}),3)
    contour = (np.vstack((top,lower[::-1]))-[227,222])*8
    ImageDraw.Draw(ink).polygon([tuple(point) for point in contour],fill=resting_ink)
    patch.alpha_composite(ink.resize(patch.size,Image.Resampling.LANCZOS))
    return patch
