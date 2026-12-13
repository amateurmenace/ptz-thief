// Shared in-memory luminance grid for live video and comparisons of saved JPEGs.
#pragma once
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>

namespace {
constexpr int W=320,H=180;
using Picture=std::array<unsigned char,W*H>;
double contrast(const Picture& gray){
    double v=0,vv=0;
    for(auto x:gray){v+=x;vv+=x*x;}
    return sqrt(std::max(0.,vv/gray.size()-pow(v/gray.size(),2)));
}
struct Match {double score=-2;int x=0,y=0;};
double corr(const Picture& a,const Picture& b,int dx,int dy,int stride){
    double sx=0,sy=0,sxx=0,syy=0,sxy=0,n=0;
    for(int y=34;y<H-34;y+=stride){
        for(int x=54;x<W-54;x+=stride){
            double l=a[W*y+x],r=b[W*(y+dy)+x+dx];
            sx+=l;sy+=r;sxx+=l*l;syy+=r*r;sxy+=l*r;n++;
        }
    }
    double den=sqrt(std::max(0.,(n*sxx-sx*sx)*(n*syy-sy*sy)));
    return den>0?(n*sxy-sx*sy)/den:-1;
}
void compare(int fd,const Picture& a,const Picture& b,double wall=0){
    Match m;
    double scores[61][97];
    for(int dy=-30;dy<=30;++dy)for(int dx=-48;dx<=48;++dx){
        double r=corr(a,b,dx,dy,4);
        scores[dy+30][dx+48]=r;
        if(r>m.score)m={r,dx,dy};
    }
    double next=-2;
    for(int y=-30;y<=30;++y)for(int x=-48;x<=48;++x)
        if(abs(x-m.x)>4||abs(y-m.y)>4)next=std::max(next,scores[y+30][x+48]);
    bool confident=std::min(contrast(a),contrast(b))>8 && m.score>.80 && m.score-next>.025 &&
                   abs(m.x)<48 && abs(m.y)<30;
    if(wall)dprintf(fd,"FRAME %.6f ",wall);
    dprintf(fd,"MATCH %d %d %.5f %.5f %.5f %d\n",m.x,m.y,m.score,corr(a,b,0,0,1),m.score-next,confident);
}
}
