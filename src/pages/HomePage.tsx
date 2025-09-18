import { Link } from "react-router-dom";

export default function HomePage() {
    return (
        <div style={{padding:24}}>
            <h1>PDF Formatter Demo</h1>
            <p>프로토타입 라우팅 데모입니다.</p>
            <div style={{display: 'flex', gap: '20px', marginTop: '20px'}}>
                <Link to="/e-link/editor" style={{
                    padding: '10px 20px',
                    backgroundColor: '#007bff',
                    color: 'white',
                    textDecoration: 'none',
                    borderRadius: '5px',
                    display: 'inline-block'
                }}>
                    PDF Editor로 이동
                </Link>
                <Link to="/e-link/viewer" style={{
                    padding: '10px 20px',
                    backgroundColor: '#28a745',
                    color: 'white',
                    textDecoration: 'none',
                    borderRadius: '5px',
                    display: 'inline-block'
                }}>
                    PDF Viewer로 이동
                </Link>
            </div>
        </div>
    );
}
