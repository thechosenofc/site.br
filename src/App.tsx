import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { FormLayout, StepRoute } from './pages/form/FormRoutes';
import { NotFoundPage } from './pages/NotFoundPage';
import { ReviewPage } from './pages/ReviewPage';
import { WelcomePage } from './pages/WelcomePage';

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<WelcomePage />} />
        <Route path="formulario" element={<FormLayout />}>
          <Route index element={<Navigate to="1" replace />} />
          <Route path=":step" element={<StepRoute />} />
        </Route>
        <Route path="revisar/:token" element={<ReviewPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
